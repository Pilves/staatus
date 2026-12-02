import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import Stripe from 'stripe';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const provider = vi.hoisted(() => ({
  checkout: { sessions: { create: vi.fn(), retrieve: vi.fn(), list: vi.fn(), expire: vi.fn() } },
  customers: { create: vi.fn() }, subscriptions: { list: vi.fn(), update: vi.fn() },
}));
vi.mock('../lib/billing/stripe', async () => {
  const { default: SDK } = await import('stripe');
  return { stripeClient: () => ({ ...provider, webhooks: new SDK('fixture_key').webhooks }) };
});
const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)('Stripe billing with restricted tenant transactions', () => {
  let client: typeof import('../db/client');
  let schema: typeof import('../db/schema');
  let service: typeof import('../lib/billing/service');
  let cancel: typeof import('../app/api/owner/billing/cancel/route');
  let portal: typeof import('../app/api/owner/billing/portal/route');
  let webhook: typeof import('../app/api/billing/webhook/route');
  let checkout: typeof import('../app/api/owner/billing/checkout/route');
  const tenants = [0, 1].map((i) => ({ id: randomUUID(), name: 'Billing fixture', subdomain: `billing-${randomUUID()}`, stripeCustomerId: `cus_billing_${i}_${randomUUID()}` }));
  const users = ['owner', 'employee', 'location_manager', 'secondOwner'].map((role) => ({ id: randomUUID(), email: `${role}-${randomUUID()}@example.invalid`, role }));
  const tokens = new Map<string, string>();
  const secret = 'whsec_billing_fixture_only';
  const tenantId = tenants[0].id;
  const host = `${tenants[0].subdomain}.billing.example.invalid`;
  const request = (role = 'owner', input?: unknown, origin = `https://${host}`) => new NextRequest(`https://${host}/api/owner/billing/checkout`, {
    method: 'POST', headers: { host, origin, cookie: `__Host-olek_session=${tokens.get(role) ?? ''}`, 'content-type': 'application/json' },
    body: JSON.stringify(input ?? { module: 'scheduling', interval: 'month' }),
  });
  const state = () => client.withTenantContext(tenantId, (tx) => tx.select().from(schema.moduleEntitlement));
  const event = (id = `evt_${randomUUID()}`, customer = tenants[0].stripeCustomerId) => ({
    id, object: 'event', type: 'customer.subscription.updated', created: Math.floor(Date.now() / 1000), data: { object: { customer } },
  } as Stripe.Event);
  const deliver = async (input = event(), signature?: string, requestHost = 'admin.billing.example.invalid') => {
    const payload = JSON.stringify(input);
    const signed = signature ?? new Stripe('fixture_key').webhooks.generateTestHeaderString({ payload, secret });
    return webhook.POST(new Request(`https://${requestHost}/api/billing/webhook`, {
      method: 'POST', headers: { host: requestHost, 'stripe-signature': signed }, body: payload,
    }));
  };

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', url!);
    vi.stubEnv('APP_ROOT_DOMAIN', 'billing.example.invalid');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STRIPE_SECRET_KEY', 'fixture_key');
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
    vi.stubEnv('STRIPE_DONATIONS_ENABLED', 'true');
    vi.resetModules();
    client = await import('../db/client'); schema = await import('../db/schema');
    service = await import('../lib/billing/service');
    cancel = await import('../app/api/owner/billing/cancel/route');
    portal = await import('../app/api/owner/billing/portal/route'); webhook = await import('../app/api/billing/webhook/route');
    checkout = await import('../app/api/owner/billing/checkout/route');
    const sessions = await import('../lib/auth/session');
    const { rows } = await client.pool.query('select rolsuper, rolbypassrls from pg_roles where rolname = current_user');
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    await client.db.insert(schema.business).values(tenants);
    await client.db.insert(schema.user).values(users.map(({ id, email }) => ({ id, email })));
    await client.withTenantContext(tenantId, (tx) => tx.insert(schema.membership).values(users.map(({ id, role }) => ({ businessId: tenantId, userId: id, role: role === 'secondOwner' ? 'owner' : role as 'owner' | 'employee' | 'location_manager' }))));
    for (const user of users) tokens.set(user.role, (await sessions.createSession(user.id)).token);
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    await client.withTenantContext(tenantId, tx => tx.delete(schema.supportCustomer));
    provider.customers.create.mockImplementation(async ({ metadata }) => ({ id: 'cus_' + metadata.donor }));
    provider.checkout.sessions.list.mockReturnValue([]);
    provider.subscriptions.list.mockReturnValue([]);
    provider.checkout.sessions.create.mockResolvedValue({ id: 'cs_fixture' });
    provider.checkout.sessions.retrieve.mockResolvedValue({ status: 'open', url: 'https://checkout.stripe.com/fixture' });
  });
  afterAll(async () => {
    if (client) {
      await client.db.delete(schema.business).where(inArray(schema.business.id, tenants.map((t) => t.id)));
      await client.db.delete(schema.user).where(inArray(schema.user.id, users.map((u) => u.id)));
      await client.pool.end();
    }
    vi.unstubAllEnvs();
  });

  it('authenticates the owner and tenant before offering support', async () => {
    expect(await service.getBillingSummary(request())).toEqual({ enabled: true, monthly: [] });
    for (const role of ['employee', 'location_manager', 'absent']) {
      const expected = role === 'absent' ? 401 : 403;
      expect((await checkout.POST(request(role, { frequency: 'once', euros: 5, requestId: randomUUID() }))).status).toBe(expected);
      expect((await portal.POST(request(role))).status).toBe(expected);
    }
    const otherHost = tenants[1].subdomain + '.billing.example.invalid';
    const other = new NextRequest('https://' + otherHost + '/api/owner/billing/checkout', {
      method: 'POST', headers: { host: otherHost, origin: 'https://' + otherHost, cookie: '__Host-olek_session=' + tokens.get('owner'), 'content-type': 'application/json' },
      body: JSON.stringify({ frequency: 'once', euros: 10, requestId: randomUUID() }),
    });
    expect((await checkout.POST(other)).status).toBe(403);
    expect((await checkout.POST(request('owner', {}, 'https://other.invalid'))).status).toBe(403);
    expect(provider.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('creates a EUR single payment without granting access', async () => {
    const input = { frequency: 'once', euros: 10, requestId: randomUUID() };
    expect((await checkout.POST(request('owner', input))).status).toBe(200);
    expect(provider.checkout.sessions.create).toHaveBeenCalledWith({
      metadata: { workspace: tenantId, donor: users[0].id, purpose: 'staatus_ai_support', euros: '10' },
      adaptive_pricing: { enabled: false }, managed_payments: { enabled: false }, mode: 'payment', submit_type: 'donate',
      line_items: [{ price_data: { currency: 'eur', unit_amount: 1000, product_data: { name: 'Staatus · AI token costs' } }, quantity: 1 }],
      success_url: 'https://' + host + '/owner/billing?checkout=returned', cancel_url: 'https://' + host + '/owner/billing',
    }, { idempotencyKey: 'staatus-support-' + tenantId + '-' + users[0].id + '-once-10-' + input.requestId });
    expect(await state()).toEqual([]);
    expect((await checkout.POST(request())).status).toBe(400);
    expect((await portal.POST(request())).status).toBe(410);
  });

  it('isolates two owners’ payment methods and reuses an open monthly session', async () => {
    const input = { frequency: 'monthly', euros: 10, requestId: randomUUID() };
    const meta = { purpose: 'staatus_ai_support', workspace: tenantId, donor: users[0].id };
    const open = { id: 'cs_fixture', mode: 'subscription', url: 'https://checkout.stripe.com/fixture', metadata: { ...meta, euros: '10' } };
    let sessions: typeof open[] = [];
    provider.checkout.sessions.list.mockImplementation(() => sessions);
    provider.checkout.sessions.create.mockImplementation(async () => { sessions = [open]; return open; });
    const concurrent = await Promise.all([checkout.POST(request('owner', input)), checkout.POST(request('owner', { ...input, requestId: randomUUID() }))]);
    expect(concurrent.map(response => response.status)).toEqual([200, 200]);
    expect(provider.checkout.sessions.create).toHaveBeenCalledTimes(1);
    expect(provider.customers.create).toHaveBeenCalledTimes(1);
    expect(provider.checkout.sessions.create.mock.calls[0][0]).toMatchObject({
      mode: 'subscription', customer: 'cus_' + users[0].id, subscription_data: { metadata: meta },
      line_items: [{ price_data: { currency: 'eur', unit_amount: 1000, recurring: { interval: 'month' } }, quantity: 1 }],
    });
    sessions = [];
    expect((await checkout.POST(request('secondOwner', input))).status).toBe(200);
    const mappings = await client.withTenantContext(tenantId, tx => tx.select().from(schema.supportCustomer));
    expect(new Set(mappings.map(row => row.stripeCustomerId)).size).toBe(2);
    expect(await client.withTenantContext(tenants[1].id, tx => tx.select().from(schema.supportCustomer))).toEqual([]);
    expect(provider.checkout.sessions.create.mock.calls[1][0].customer).not.toBe(tenants[0].stripeCustomerId);
  });

  it('allows only the donor to stop a marked monthly payment and prevents another until it ends', async () => {
    const input = { frequency: 'monthly', euros: 5, requestId: randomUUID() };
    await checkout.POST(request('owner', input));
    const meta = { purpose: 'staatus_ai_support', workspace: tenantId, donor: users[0].id };
    const sub = { id: 'sub_owned', status: 'active', metadata: meta, cancel_at_period_end: false,
      items: { data: [{ price: { currency: 'eur', unit_amount: 500 } }] } };
    const unrelated = { ...sub, id: 'sub_unrelated', metadata: { ...meta, purpose: 'unrelated' } };
    provider.subscriptions.list.mockReturnValue([sub, unrelated]);
    expect((await checkout.POST(request('owner', input))).status).toBe(409);
    expect((await cancel.POST(request('secondOwner', { subscriptionId: sub.id }))).status).toBe(404);
    expect((await cancel.POST(request('owner', { subscriptionId: unrelated.id }))).status).toBe(404);
    expect((await cancel.POST(request('employee', { subscriptionId: sub.id }))).status).toBe(403);
    expect((await cancel.POST(request('owner', { subscriptionId: sub.id }, 'https://other.invalid'))).status).toBe(403);
    expect(provider.subscriptions.update).not.toHaveBeenCalled();
    vi.stubEnv('STRIPE_DONATIONS_ENABLED', 'false');
    try {
      expect(await service.getBillingSummary(request())).toEqual({ enabled: false, monthly: [{ id: sub.id, ends: false, euros: 5 }] });
      expect((await cancel.POST(request('owner', { subscriptionId: sub.id }))).status).toBe(200);
      expect(provider.subscriptions.update).toHaveBeenCalledWith(sub.id, { cancel_at_period_end: true }, { idempotencyKey: 'staatus-stop-' + sub.id });
      sub.cancel_at_period_end = true;
      expect((await cancel.POST(request('owner', { subscriptionId: sub.id }))).status).toBe(200);
      expect(provider.subscriptions.update).toHaveBeenCalledTimes(1);
      expect(await state()).toEqual([]);
    } finally { vi.stubEnv('STRIPE_DONATIONS_ENABLED', 'true'); }
  });

  it('acknowledges authentic legacy deliveries without recording or changing entitlements', async () => {
    const incoming = event();
    expect((await deliver(incoming, undefined, host)).status).toBe(404);
    expect((await deliver(incoming, 'invalid')).status).toBe(400);
    expect((await deliver(incoming)).status).toBe(200);
    expect((await deliver(incoming)).status).toBe(200);
    expect(await state()).toEqual([]);
    expect(await client.withTenantContext(tenantId, tx => tx.select().from(schema.billingSubscription))).toEqual([]);
  });
});
