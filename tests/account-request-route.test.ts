import { randomBytes, randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const url = process.env.TEST_DATABASE_URL;
const host = 'signup.example.invalid';
const prefix = randomUUID().slice(0, 8);
const password = () => randomBytes(24).toString('base64url');

describe('trusted workspace registration links', () => {
  it('uses the configured local port, and only the trusted HTTPS host for an independent deployment', async () => {
    const { signupOrigin } = await import('../lib/auth/signup-host');
    try {
      vi.stubEnv('APP_ROOT_DOMAIN', 'localhost');
      vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:4311');
      expect(signupOrigin()).toBe('http://localhost:4311');
      vi.stubEnv('APP_ROOT_DOMAIN', host);
      for (const value of ['https://unrelated.invalid', `http://${host}`, `https://other.invalid@${host}/`]) {
        vi.stubEnv('NEXT_PUBLIC_APP_URL', value);
        expect(signupOrigin()).toBe(`https://${host}`);
      }
      vi.stubEnv('NEXT_PUBLIC_APP_URL', `https://${host}:8443`);
      expect(signupOrigin()).toBe(`https://${host}:8443`);
    } finally { vi.unstubAllEnvs(); }
  });
});

describe.skipIf(!url)('free self-service registration with a restricted database', () => {
  let client: typeof import('../db/client');
  let schema: typeof import('../db/schema');
  let begin: typeof import('../app/api/account-request/route').POST;
  let confirm: typeof import('../app/api/account-request/confirm/route').POST;
  let availability: typeof import('../app/api/account-request/availability/route').GET;
  let delivery: typeof import('../lib/auth/workspace-signup-email').deliverWorkspaceSignup;
  let authorize: typeof import('../lib/auth/access').authorizeIdentity;
  const other = { id: randomUUID(), name: 'Existing workplace', subdomain: `existing-${prefix}` };
  const fixtureEmails = new Set<string>();
  const fixtureSubdomains = new Set([other.subdomain]);
  const signupIds = new Set<string>();
  let n = 0;

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', url!);
    vi.stubEnv('APP_ROOT_DOMAIN', host);
    vi.stubEnv('SMTP_FROM', 'test@example.invalid');
    vi.stubEnv('TRUST_PROXY_HEADERS', 'true');
    vi.stubEnv('NODE_ENV', 'production');
    vi.resetModules();
    client = await import('../db/client');
    schema = await import('../db/schema');
    ({ POST: begin } = await import('../app/api/account-request/route'));
    ({ POST: confirm } = await import('../app/api/account-request/confirm/route'));
    ({ GET: availability } = await import('../app/api/account-request/availability/route'));
    ({ deliverWorkspaceSignup: delivery } = await import('../lib/auth/workspace-signup-email'));
    ({ authorizeIdentity: authorize } = await import('../lib/auth/access'));
    const { rows } = await client.pool.query('select rolsuper, rolbypassrls from pg_roles where rolname=current_user');
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    await client.db.insert(schema.business).values(other);
  });
  afterAll(async () => {
    try {
      if (!client) return;
      const emails = [...fixtureEmails];
      if (emails.length) {
        const pending = await client.db.delete(schema.workspaceSignup).where(inArray(schema.workspaceSignup.email, emails))
          .returning({ id: schema.workspaceSignup.id });
        for (const row of pending) signupIds.add(row.id);
      }
      await client.pool.query("DELETE FROM pgboss.job WHERE name='auth-owner-invitation' AND data->>'signupId'=ANY($1::text[])", [[...signupIds]]);
      await client.db.delete(schema.business).where(inArray(schema.business.subdomain, [...fixtureSubdomains]));
      if (emails.length) await client.db.delete(schema.user).where(inArray(schema.user.email, emails));
    } finally { await client?.pool.end(); vi.unstubAllEnvs(); }
  });

  function post(body: unknown, actualHost = host, more: Record<string, string> = {}) {
    return new NextRequest(`https://${actualHost}/api/account-request`, {
      method: 'POST', body: JSON.stringify(body), headers: {
        host: actualHost, origin: `https://${actualHost}`, 'content-type': 'application/json',
        'x-real-ip': `192.0.2.${++n}`, ...more,
      },
    });
  }
  function input() {
    const id = randomUUID().slice(0, 8);
    const email = `${prefix}-${id}@example.invalid`;
    const subdomain = `cafe-${prefix}-${id}`;
    fixtureEmails.add(email);
    fixtureSubdomains.add(subdomain);
    return { business: 'Example café', email, subdomain, locale: 'et' as const };
  }
  const account = (email: string) => client.db.select().from(schema.user).where(eq(schema.user.email, email));
  const workspace = (subdomain: string) => client.db.select().from(schema.business).where(eq(schema.business.subdomain, subdomain));
  const pending = (email: string) => client.db.select().from(schema.workspaceSignup).where(eq(schema.workspaceSignup.email, email));

  async function emailedToken(data: ReturnType<typeof input>) {
    const response = await begin(post(data));
    expect(response.status).toBe(202);
    expect(response.headers.has('set-cookie')).toBe(false);
    const [signup] = await pending(data.email);
    signupIds.add(signup.id);
    const { rows } = await client.pool.query(
      "select data from pgboss.job where name='auth-owner-invitation' and data->>'signupId'=$1", [signup.id],
    );
    expect(rows.map(r => r.data)).toEqual([{ signupId: signup.id, locale: data.locale }]);
    let link: URL | undefined;
    await delivery(rows[0].data, { sendMail: async (mail) => {
      const match = String(mail.text).match(/^https?:\/\/\S+/m);
      if (match) link = new URL(match[0]);
      return {};
    } } as Parameters<typeof delivery>[1]);
    if (!link || link.host !== host || link.pathname !== '/register') throw new Error('registration_email_shape');
    const token = new URLSearchParams(link.hash.slice(1)).get('token');
    if (!token || link.searchParams.has('token')) throw new Error('registration_email_fragment');
    return { token, password: password(), privacyAccepted: true };
  }

  it('creates a workspace and its first owner after email proof, with access confined to that workspace', async () => {
    const data = input();
    const proof = await emailedToken(data);
    expect((await account(data.email)).length).toBe(0);
    expect((await workspace(data.subdomain)).length).toBe(0);
    const [first, second] = await Promise.all([confirm(post(proof)), confirm(post(proof))]);
    expect([first.status, second.status].sort()).toEqual([201, 400]);
    const [owner] = await account(data.email);
    const [created] = await workspace(data.subdomain);
    expect(owner.isPlatformAdmin).toBe(false);
    expect(owner.privacyNoticeAcceptedAt).toBeInstanceOf(Date);
    expect(await authorize(owner, { kind: 'tenant', businessId: created.id })).toMatchObject({ role: 'owner' });
    expect(await authorize(owner, { kind: 'admin' })).toBeNull();
    expect(await authorize(owner, { kind: 'tenant', businessId: other.id })).toBeNull();
    expect(await pending(data.email)).toHaveLength(0);
  });

  it('preserves existing credentials, requires consent, and refuses platform admin identities', async () => {
    const data = input();
    const existing = password();
    const { hashPassword } = await import('../lib/auth/password');
    const originalHash = await hashPassword(existing);
    await client.db.insert(schema.user).values({ email: data.email, passwordHash: originalHash });
    const proof = await emailedToken(data);
    expect((await confirm(post(proof))).status).toBe(400);
    expect((await confirm(post({ ...proof, password: existing, privacyAccepted: false }))).status).toBe(400);
    expect(await workspace(data.subdomain)).toHaveLength(0);
    expect((await confirm(post({ ...proof, password: existing }))).status).toBe(201);
    expect((await account(data.email))[0].passwordHash === originalHash).toBe(true);
    const admin = input();
    await client.db.insert(schema.user).values({ email: admin.email, passwordHash: originalHash, isPlatformAdmin: true });
    const adminProof = await emailedToken(admin);
    expect((await confirm(post({ ...adminProof, password: existing }))).status).toBe(400);
    expect(await workspace(admin.subdomain)).toHaveLength(0);
  });

  it('rolls back the losing account during a concurrent address claim and rejects expired mail', async () => {
    const a = input();
    const b = { ...input(), subdomain: a.subdomain };
    const [one, two] = await Promise.all([emailedToken(a), emailedToken(b)]);
    const results = await Promise.all([confirm(post(one)), confirm(post(two))]);
    expect(results.map(x => x.status).sort()).toEqual([201, 409]);
    expect([...(await account(a.email)), ...(await account(b.email))]).toHaveLength(1);
    const c = input();
    const expired = await emailedToken(c);
    await client.db.update(schema.workspaceSignup).set({ expiresAt: new Date(0) }).where(eq(schema.workspaceSignup.email, c.email));
    expect((await confirm(post(expired))).status).toBe(400);
    expect(await workspace(c.subdomain)).toHaveLength(0);
  });

  it('applies host, role input, origin, reserved-address, honeypot and rate controls before signup', async () => {
    const data = input();
    expect((await begin(post({ ...data, website: 'filled' }))).status).toBe(202);
    expect(await pending(data.email)).toHaveLength(0);
    for (const change of [{ subdomain: 'admin' }, { subdomain: 'bad.address' }, { email: 'invalid' }, { isPlatformAdmin: true }]) {
      expect((await begin(post({ ...data, ...change }))).status).toBe(400);
    }
    expect((await begin(post({ ...data, subdomain: other.subdomain }))).status).toBe(409);
    for (const actual of [`admin.${host}`, `tenant.${host}`, 'unrelated.invalid']) {
      const request = () => post(data, actual, { 'x-tenant-kind': 'apex' });
      expect((await begin(request())).status).toBe(404);
      expect((await confirm(request())).status).toBe(404);
    }
    expect((await begin(post(data, host, { origin: 'https://other.invalid' }))).status).toBe(403);
    const attempts = await Promise.all(Array.from({ length: 6 }, () => begin(post({ ...data, website: 'x' }, host, { 'x-real-ip': '203.0.113.77' }))));
    expect(attempts.map(r => r.status).sort()).toEqual([202, 202, 202, 202, 202, 429]);
    expect((await Promise.all([begin(post(data)), begin(post(data))])).map(r => r.status)).toEqual([202, 202]);
    const correction = { ...data, subdomain: 'corrected-' + prefix };
    expect((await begin(post(correction))).status).toBe(202);
    const held = await pending(data.email);
    expect(held.map(item => item.subdomain)).toEqual([data.subdomain]);
    await client.db.update(schema.workspaceSignup).set({ createdAt: new Date(Date.now() - 6 * 60_000) })
      .where(eq(schema.workspaceSignup.id, held[0].id));
    expect((await begin(post(correction))).status).toBe(202);
    expect((await pending(data.email)).map(item => item.subdomain).sort()).toEqual([data.subdomain, correction.subdomain].sort());
  });

  it('reports available addresses only on the public host', async () => {
    const check = (subdomain: string, actual = host) => availability(new NextRequest(
      `https://${actual}/api/account-request/availability?subdomain=${encodeURIComponent(subdomain)}`,
      { headers: { host: actual, 'x-real-ip': '203.0.113.78', 'x-tenant-kind': 'apex' } },
    ));
    for (const [label, expected] of [[input().subdomain, true], [other.subdomain, false], ['admin', false], ['www', false], ['x'.repeat(64), false]] as const) {
      expect(await (await check(label)).json()).toEqual({ available: expected });
    }
    expect((await check('somewhere', `admin.${host}`)).status).toBe(404);
  });
});
