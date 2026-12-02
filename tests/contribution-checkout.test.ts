import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwnerRequest } from '@/lib/auth/owner-access';

const { create, retrieve } = vi.hoisted(() => ({ create: vi.fn(), retrieve: vi.fn() }));
vi.mock('@/lib/auth/owner-access', () => ({ ownerAccess: async () => ({ businessId: 'business', userId: 'owner' }) }));
vi.mock('@/lib/billing/stripe', () => ({ stripeClient: () => ({ checkout: { sessions: { create, retrieve } } }) }));
import { createCheckout } from '@/lib/billing/service';

const request: OwnerRequest = { headers: new Headers({ host: 'workspace.example.invalid' }), cookies: { get: () => undefined } };
const requestId = 'c0b9602c-a373-499e-9bfb-3e0751b2ce66';

describe('contribution checkout', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.stubEnv('STRIPE_DONATIONS_ENABLED', 'true'); vi.stubEnv('STRIPE_SECRET_KEY', 'fixture'); });
  afterEach(() => vi.unstubAllEnvs());

  it.each([5, 10, 25, 7, 1000])('offers a single payment of %i euros and safely retries it', async euros => {
    create.mockResolvedValue({ id: 'cs_fixture' });
    retrieve.mockResolvedValue({ status: 'open', url: 'https://checkout.stripe.com/fixture' });
    const input = { frequency: 'once', euros, requestId };
    await createCheckout(request, input);
    await createCheckout(request, input);
    const [params, options] = create.mock.calls[0];
    expect(params).toMatchObject({ mode: 'payment', submit_type: 'donate', managed_payments: { enabled: false }, line_items: [{ price_data: { currency: 'eur', unit_amount: euros * 100 }, quantity: 1 }] });
    expect(params.line_items[0].price_data).not.toHaveProperty('recurring');
    expect(params).not.toHaveProperty('subscription_data');
    expect(create.mock.calls[1][1]).toEqual(options);
  });

  it.each([{ euros: 0 }, { euros: -5 }, { euros: 4 }, { euros: 1001 }, { euros: 5.5 }, { euros: '10' }, { module: 'scheduling', interval: 'month' }, { frequency: 'annual', euros: 5 }, { euros: 5, returnUrl: 'https://example.invalid' }])('refuses other amounts and old purchase inputs', async input => {
    expect(await createCheckout(request, { frequency: 'once', requestId, ...input })).toEqual({ error: 'invalid_request' });
    expect(create).not.toHaveBeenCalled();
  });

  it.each([['expired', 'checkout_expired'], ['complete', 'checkout_completed']])('reports a replayed session that is now %s', async (status, error) => {
    create.mockResolvedValue({ id: 'cs_fixture', status: 'open', url: 'https://checkout.stripe.com/fixture' });
    retrieve.mockResolvedValue({ status });
    expect(await createCheckout(request, { frequency: 'once', euros: 5, requestId })).toEqual({ error });
    expect(retrieve).toHaveBeenCalledWith('cs_fixture');
  });

  it('uses a configured key in deployments without a switch', async () => {
    vi.stubEnv('STRIPE_DONATIONS_ENABLED', undefined);
    create.mockResolvedValue({ id: 'cs_fixture' });
    retrieve.mockResolvedValue({ status: 'open', url: 'https://checkout.stripe.com/fixture' });
    expect(await createCheckout(request, { frequency: 'once', euros: 5, requestId })).toEqual({ url: 'https://checkout.stripe.com/fixture' });
  });

  it.each(['false', '', 'tru'])('disables new Checkout for the switch value "%s"', async flag => {
    vi.stubEnv('STRIPE_DONATIONS_ENABLED', flag);
    expect(await createCheckout(request, { frequency: 'once', euros: 5, requestId })).toEqual({ error: 'billing_not_configured' });
    expect(create).not.toHaveBeenCalled();
  });

  it('requires a configured key even when explicitly enabled', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', '');
    expect(await createCheckout(request, { frequency: 'once', euros: 5, requestId })).toEqual({ error: 'billing_not_configured' });
    expect(create).not.toHaveBeenCalled();
  });
});
