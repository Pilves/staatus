import Stripe from 'stripe';

export function stripeClient() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('billing_not_configured');
  return new Stripe(key, { maxNetworkRetries: 2, timeout: 10_000 });
}
