import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Client, type ClientConfig } from 'pg';

type Connection = { host: string; port: number; user: string; password: string; database: string };
type SetupCode = 'invalid_configuration' | 'local_only' | 'distinct_credentials_required'
  | 'missing_migrations' | 'migration_owner_mismatch' | 'incompatible_role' | 'credential_mismatch' | 'setup_failed';

export class LocalRuntimeSetupError extends Error {
  constructor(readonly code: SetupCode) { super(code); }
}

function connection(value: string | undefined): Connection {
  if (!value || value !== value.trim() || value.includes('?') || value.includes('#')) {
    throw new LocalRuntimeSetupError('invalid_configuration');
  }
  try {
    const url = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error();
    const hostname = url.hostname.toLowerCase();
    if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
      throw new LocalRuntimeSetupError('local_only');
    }
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    const database = decodeURIComponent(url.pathname.slice(1));
    const port = Number(url.port || '5432');
    if (!user || !password || !database || url.pathname.slice(1).includes('/') ||
      [user, password, database].some((part) => part.includes('\0')) ||
      Buffer.byteLength(user) > 63 || Buffer.byteLength(database) > 63 ||
      !Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    return { host: hostname === '[::1]' ? '::1' : '127.0.0.1', port, user, password, database };
  } catch (error) {
    if (error instanceof LocalRuntimeSetupError) throw error;
    throw new LocalRuntimeSetupError('invalid_configuration');
  }
}

export function parseLocalRuntimeSetupEnvironment(environment: NodeJS.ProcessEnv) {
  if (environment.NODE_ENV === 'production') throw new LocalRuntimeSetupError('local_only');
  const owner = connection(environment.LOCAL_DATABASE_OWNER_URL);
  const runtime = connection(environment.DATABASE_URL);
  if (owner.host !== runtime.host || owner.port !== runtime.port || owner.database !== runtime.database) {
    throw new LocalRuntimeSetupError('invalid_configuration');
  }
  if (owner.user === runtime.user || owner.password === runtime.password) {
    throw new LocalRuntimeSetupError('distinct_credentials_required');
  }
  return { owner, runtime };
}

function createClient(config: Connection) {
  // Construct explicit pg options; URL query strings and PG* environment values
  // cannot substitute another host, Unix socket, user, database or startup role.
  const options: ClientConfig = { ...config, ssl: false, options: '-c search_path=pg_catalog,public',
    application_name: 'olek-local-runtime-setup', connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000, query_timeout: 12_000, idle_in_transaction_session_timeout: 15_000 };
  const client = new Client(options);
  client.on('error', () => {});
  return client;
}

async function checkCredentials(config: Connection) {
  const client = createClient(config);
  try {
    await client.connect();
    const result = await client.query('SELECT current_user AS name, current_database() AS database');
    if (result.rows[0]?.name !== config.user || result.rows[0]?.database !== config.database) throw new Error();
  } catch { throw new LocalRuntimeSetupError('credential_mismatch'); }
  finally { await client.end().catch(() => {}); }
}

async function roleState(client: Client, role: string) {
  const result = await client.query<{ safe: boolean }>(
    `SELECT r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolbypassrls
       AND NOT r.rolcreatedb AND NOT r.rolcreaterole AND NOT r.rolreplication
       AND r.rolconfig IS NULL
       AND NOT EXISTS (SELECT FROM pg_db_role_setting s WHERE s.setrole=r.oid)
       AND NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)
       AND NOT EXISTS (SELECT FROM pg_shdepend d WHERE d.refclassid='pg_authid'::regclass
         AND d.refobjid=r.oid AND d.deptype='o')
       AND NOT EXISTS (SELECT FROM pg_database d WHERE has_database_privilege(r.oid,d.oid,'CREATE'))
       AND NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname !~ '^pg_(toast_)?temp_'
         AND has_schema_privilege(r.oid,n.oid,'CREATE')) AS safe
     FROM pg_roles r WHERE r.rolname=$1`, [role],
  );
  return result.rows[0];
}

async function checkMigrations(client: Client) {
  const journal = JSON.parse(await readFile(resolve('db/migrations/meta/_journal.json'), 'utf8')) as { entries: { when: number }[] };
  const prerequisites = await client.query<{ ready: boolean }>(
    `SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL
       AND to_regclass('public.owner_invitation') IS NOT NULL
       AND to_regclass('pgboss.version') IS NOT NULL
       AND to_regclass('pgboss.queue') IS NOT NULL AS ready`,
  );
  if (!prerequisites.rows[0]?.ready) throw new LocalRuntimeSetupError('missing_migrations');
  const applied = await client.query<{ created_at: string }>('SELECT created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at');
  const expected = journal.entries.map((entry) => String(entry.when)).sort();
  if (JSON.stringify(applied.rows.map((row) => row.created_at).sort()) !== JSON.stringify(expected)) {
    throw new LocalRuntimeSetupError('missing_migrations');
  }
  const queues = await client.query<{ ready: boolean }>(
    `SELECT (SELECT version FROM pgboss.version)=42 AND
      (SELECT count(*) FROM pgboss.queue WHERE name IN ('auth-password-reset','auth-owner-invitation')
        AND policy='standard' AND NOT partition AND NOT notify AND table_name='job_common')=2 AS ready`,
  );
  if (!queues.rows[0]?.ready) throw new LocalRuntimeSetupError('missing_migrations');
}

async function checkMigrationOwner(client: Client) {
  // ALTER DEFAULT PRIVILEGES applies to objects created by the connected role,
  // even if another superuser is capable of granting access to today's tables.
  const result = await client.query<{ owns: boolean }>(
    `SELECT NOT EXISTS (
       SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname IN ('public','pgboss') AND c.relowner<>current_user::regrole
     ) AND EXISTS (
       SELECT FROM pg_namespace WHERE nspname='pgboss' AND nspowner=current_user::regrole
     ) AND EXISTS (
       SELECT FROM pg_namespace n WHERE n.nspname='public' AND (
         n.nspowner=current_user::regrole OR (
           n.nspowner='pg_database_owner'::regrole AND EXISTS (
             SELECT FROM pg_database WHERE datname=current_database() AND datdba=current_user::regrole
           )
         )
       )
     ) AS owns`,
  );
  if (!result.rows[0]?.owns) throw new LocalRuntimeSetupError('migration_owner_mismatch');
}

export async function setupLocalRuntime(environment: NodeJS.ProcessEnv = process.env): Promise<void> {
  const config = parseLocalRuntimeSetupEnvironment(environment);
  const client = createClient(config.owner);
  let transaction = false;
  try {
    await client.connect();
    await client.query('BEGIN');
    transaction = true;
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('olek.local-runtime.' || $1,0))", [config.runtime.user]);
    await checkMigrations(client);
    await checkMigrationOwner(client);
    const existing = await roleState(client, config.runtime.user);
    if (existing && !existing.safe) throw new LocalRuntimeSetupError('incompatible_role');
    // Validate existing credentials before grants. Never reset an existing role's
    // password or silently strip unrelated privileges to make it fit this tool.
    if (existing) await checkCredentials(config.runtime);
    else {
      const statement = await client.query<{ sql: string }>(
        "SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', $1::text, $2::text) AS sql",
        [config.runtime.user, config.runtime.password],
      );
      await client.query(statement.rows[0].sql);
    }
    // A new role may inherit CREATE from PUBLIC on an older/custom database.
    // Refuse it and roll back rather than changing any existing PUBLIC grants.
    if (!(await roleState(client, config.runtime.user))?.safe) throw new LocalRuntimeSetupError('incompatible_role');
    const grants = await client.query<{ sql: string }>(
      `SELECT format(
        'GRANT CONNECT ON DATABASE %I TO %I;
         GRANT USAGE ON SCHEMA public TO %I;
         GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO %I;
         GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO %I;
         ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO %I;
         ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE,SELECT ON SEQUENCES TO %I',
         $1::text,$2::text,$2::text,$2::text,$2::text,$2::text,$2::text) AS sql`,
      [config.runtime.database, config.runtime.user],
    );
    await client.query(grants.rows[0].sql);
    await client.query("SELECT set_config('platvorm.app_role',$1,true)", [config.runtime.user]);
    await client.query(await readFile(resolve('scripts/grant-pgboss.sql'), 'utf8'));
    if (!(await roleState(client, config.runtime.user))?.safe) throw new LocalRuntimeSetupError('incompatible_role');
    await client.query('COMMIT');
    transaction = false;
    // Newly created roles only become visible to authentication after COMMIT.
    await checkCredentials(config.runtime);
  } catch (error) {
    if (transaction) await client.query('ROLLBACK').catch(() => {});
    if (error instanceof LocalRuntimeSetupError) throw error;
    throw new LocalRuntimeSetupError('setup_failed');
  } finally { await client.end().catch(() => {}); }
}

if (require.main === module) {
  const deadline = setTimeout(() => {
    process.stderr.write('local_runtime_setup_failed:setup_timed_out\n');
    process.exit(1);
  }, 45_000);
  deadline.unref();
  void setupLocalRuntime().then(() => {
    process.stdout.write('local_runtime_setup_ok\n');
  }).catch((error: unknown) => {
    const code = error instanceof LocalRuntimeSetupError ? error.code : 'setup_failed';
    process.stderr.write(`local_runtime_setup_failed:${code}\n`);
    process.exitCode = 1;
  }).finally(() => clearTimeout(deadline));
}
