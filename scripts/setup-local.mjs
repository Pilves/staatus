import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { parseEnv } from 'node:util';
import bcrypt from 'bcrypt';
import pg from 'pg';

const local = '.local';
const names = { owner: 'staatus_owner', runtime: 'staatus_app', database: 'staatus' };
const port = Number(process.env.STAATUS_DB_PORT || 55432);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid STAATUS_DB_PORT');
if (process.env.NODE_ENV === 'production') throw new Error('The local setup command requires a development environment');

async function ensureFile(path, value) {
  try { await writeFile(path, value, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return readFile(path, 'utf8');
}
async function credential(name) {
  const value = (await ensureFile(local + '/' + name, randomBytes(24).toString('hex') + '\n')).trim();
  if (!/^[a-f0-9]{48}$/.test(value)) throw new Error('Unexpected format in .local/' + name);
  return value;
}
function run(command, args, environment = {}) {
  const child = spawnSync(command, args, { stdio: 'inherit', env: { ...process.env, ...environment } });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(command + ' did not complete successfully');
}
function url(user, password) {
  return 'postgresql://' + user + ':' + password + '@127.0.0.1:' + port + '/' + names.database;
}
async function prepare() {
  await mkdir(local, { recursive: true, mode: 0o700 });
  const ownerUrl = url(names.owner, await credential('database-owner'));
  const runtimeUrl = url(names.runtime, await credential('database-app'));
  const ownerPassword = await credential('workspace-owner');
  const template = await readFile('.env.example', 'utf8');
  const env = parseEnv(await ensureFile('.env', template.replace(/^DATABASE_URL=.*$/m, 'DATABASE_URL=' + runtimeUrl)));
  if (env.DATABASE_URL !== runtimeUrl || env.APP_ROOT_DOMAIN !== 'localhost') {
    throw new Error('Existing .env differs from the dedicated localhost setup. Use the self-host guide for your own configuration.');
  }
  run('docker', ['compose', 'up', '-d', '--wait', 'postgres'], { STAATUS_DB_PORT: String(port) });
  run('npm', ['run', 'db:migrate'], { DATABASE_URL: ownerUrl });
  run('npm', ['run', 'db:setup-local-runtime'], { LOCAL_DATABASE_OWNER_URL: ownerUrl, DATABASE_URL: runtimeUrl });
  const db = new pg.Client({ connectionString: ownerUrl });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('platvorm.app_role',$1,true)", [names.runtime]);
    for (const grant of ['public', 'pgboss', 'scheduling', 'attendance', 'tasks']) {
      await db.query(await readFile('scripts/grant-' + grant + '.sql', 'utf8'));
    }
    await db.query("INSERT INTO public.business(name,subdomain) VALUES ('My workspace','team') ON CONFLICT (subdomain) DO NOTHING");
    const { rows: [business] } = await db.query("SELECT id FROM public.business WHERE subdomain='team'");
    await db.query("SELECT set_config('app.current_business_id',$1,true)", [business.id]);
    const email = 'owner@example.invalid';
    await db.query('INSERT INTO public."user"(email,password_hash) VALUES ($1,$2) ON CONFLICT (email) DO NOTHING', [email, await bcrypt.hash(ownerPassword, 12)]);
    await db.query("INSERT INTO public.membership(business_id,user_id,role) SELECT $1,id,'owner' FROM public.\"user\" WHERE email=$2 ON CONFLICT DO NOTHING", [business.id, email]);
    await db.query('COMMIT');
  } catch (error) { await db.query('ROLLBACK'); throw error; }
  finally { await db.end(); }
  console.log('Local workspace ready. Sign in at http://team.localhost:3000 using owner@example.invalid and the password stored in .local/workspace-owner.');
}
prepare().catch(error => {
  // Dependency error objects can include connection strings. Print only our own plain setup messages.
  if (error.constructor === Error && !/postgresql:|password=|@127\./i.test(error.message)) console.error(error.message);
  else console.error('Local setup failed. Check Docker, the loopback database and file permissions.');
  process.exitCode = 1;
});
