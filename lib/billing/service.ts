import { and, eq, sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { supportCustomer } from '../../db/schema';
import type { Tx } from '../../db/tx';
import { ownerAccess, type OwnerRequest } from '../auth/owner-access';
import { customEuros } from './contributions';
import { stripeClient } from './stripe';

type Donor = { businessId: string; userId: string };
const contribution = z.object({
  frequency: z.enum(['once', 'monthly']),
  euros: z.number().int().min(customEuros.min).max(customEuros.max),
  requestId: z.uuid(),
}).strict();
const cancellation = z.object({ subscriptionId: z.string().regex(/^sub_[A-Za-z0-9_]{1,200}$/) }).strict();
const purpose = 'staatus_ai_support';

function donationsEnabled() {
  const enabled = process.env.STRIPE_DONATIONS_ENABLED;
  return Boolean(process.env.STRIPE_SECRET_KEY) && (enabled === undefined || enabled === 'true');
}

function isDonorSupport(metadata: Stripe.Metadata | null, donor: Donor) {
  return metadata?.purpose === purpose && metadata.workspace === donor.businessId && metadata.donor === donor.userId;
}

async function mappedCustomer(tx: Tx, donor: Donor) {
  const [record] = await tx.select({ id: supportCustomer.stripeCustomerId }).from(supportCustomer).where(
    and(eq(supportCustomer.businessId, donor.businessId), eq(supportCustomer.userId, donor.userId)),
  );
  return record?.id;
}

async function lockDonor(tx: Tx, donor: Donor) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'support:' + donor.businessId + ':' + donor.userId}, 0))`);
}

async function monthlySubscriptions(stripe: Stripe, customer: string, donor: Donor) {
  const current: Stripe.Subscription[] = [];
  for await (const subscription of stripe.subscriptions.list({ customer, status: 'all', limit: 100 })) {
    if (isDonorSupport(subscription.metadata, donor) && !['canceled', 'incomplete_expired'].includes(subscription.status)) current.push(subscription);
  }
  return current;
}

export async function getBillingSummary(request: OwnerRequest) {
  const donor = await ownerAccess(request);
  if ('error' in donor) return donor;
  const enabled = donationsEnabled();
  const customer = await withTenantContext(donor.businessId, tx => mappedCustomer(tx, donor));
  try {
    const current = customer ? await monthlySubscriptions(stripeClient(), customer, donor) : [];
    return { enabled, monthly: current.map(sub => ({
      id: sub.id, ends: sub.cancel_at_period_end || Boolean(sub.cancel_at),
      euros: sub.items.data[0]?.price.currency === 'eur' && sub.items.data[0].price.unit_amount !== null
        ? sub.items.data[0].price.unit_amount / 100 : null,
    })) };
  } catch {
    // Support can be stopped even after new contributions are turned off. Offer
    // a contact when the provider cannot confirm whether a monthly payment exists.
    return { enabled, monthly: null };
  }
}

export async function createCheckout(request: OwnerRequest, input: unknown) {
  const donor = await ownerAccess(request);
  if ('error' in donor) return donor;
  const parsed = contribution.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' } as const;
  if (!donationsEnabled()) return { error: 'billing_not_configured' } as const;
  const { euros, requestId, frequency } = parsed.data;
  const monthly = frequency === 'monthly';
  const protocol = process.env.NODE_ENV === 'production' ? 'https:' : 'http:';
  const back = `${protocol}//${request.headers.get('host')}/owner/billing`;
  const stripe = stripeClient();
  const metadata = { purpose, workspace: donor.businessId, donor: donor.userId };
  const idempotencyKey = `staatus-support-${donor.businessId}-${donor.userId}-${frequency}-${euros}-${requestId}`;

  async function checkout(customer?: string) {
    const params: Stripe.Checkout.SessionCreateParams = {
      // Stripe enables Managed Payments by default on some accounts and then rejects
      // a fixed-currency Checkout. Donations keep the operator as the merchant.
      adaptive_pricing: { enabled: false }, managed_payments: { enabled: false },
      mode: monthly ? 'subscription' : 'payment', ...(monthly ? { customer, subscription_data: { metadata } } : { submit_type: 'donate' }),
      metadata: { ...metadata, euros: String(euros) },
      line_items: [{ quantity: 1, price_data: {
        currency: 'eur', unit_amount: euros * 100, product_data: { name: 'Staatus · AI token costs' },
        ...(monthly ? { recurring: { interval: 'month' as const } } : {}),
      } }],
      success_url: back + '?checkout=returned', cancel_url: back,
    };
    const created = await stripe.checkout.sessions.create(params, { idempotencyKey });
    // An idempotent retry can replay the original open response after payment or expiry.
    const session = await stripe.checkout.sessions.retrieve(created.id);
    if (session.status === 'complete') return { error: 'checkout_completed' } as const;
    if (session.status === 'expired') return { error: 'checkout_expired' } as const;
    if (!session.url) throw new Error('missing_checkout_url');
    return { url: session.url };
  }

  if (!monthly) return checkout();
  return withTenantContext(donor.businessId, async tx => {
    await lockDonor(tx, donor);
    let customer = await mappedCustomer(tx, donor);
    if (!customer) {
      // A shared workspace customer could offer another owner's saved card.
      const created = await stripe.customers.create({ metadata }, { idempotencyKey: `staatus-donor-${donor.businessId}-${donor.userId}` });
      customer = created.id;
      await tx.insert(supportCustomer).values({ ...donor, stripeCustomerId: customer });
    }
    let reusable: string | null = null;
    for await (const session of stripe.checkout.sessions.list({ customer, status: 'open', limit: 100 })) {
      if (session.mode !== 'subscription' || !isDonorSupport(session.metadata, donor)) continue;
      if (!reusable && session.metadata?.euros === String(euros) && session.url) reusable = session.url;
      else await stripe.checkout.sessions.expire(session.id);
    }
    // Check after expiring other open sessions: a concurrent hosted confirmation
    // either prevents expiry or is now a subscription and blocks a second one.
    if ((await monthlySubscriptions(stripe, customer, donor)).length) return { error: 'monthly_exists' } as const;
    return reusable ? { url: reusable } : checkout(customer);
  });
}

export async function stopMonthlySupport(request: OwnerRequest, input: unknown) {
  const donor = await ownerAccess(request);
  if ('error' in donor) return donor;
  const parsed = cancellation.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' } as const;
  return withTenantContext(donor.businessId, async tx => {
    await lockDonor(tx, donor);
    const customer = await mappedCustomer(tx, donor);
    if (!customer) return { error: 'not_found' } as const;
    const stripe = stripeClient();
    const current = await monthlySubscriptions(stripe, customer, donor);
    const sub = current.find(s => s.id === parsed.data.subscriptionId);
    if (!sub) return { error: 'not_found' } as const;
    if (!sub.cancel_at && !sub.cancel_at_period_end) {
      await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true }, { idempotencyKey: 'staatus-stop-' + sub.id });
    }
    return { ending: true };
  });
}
