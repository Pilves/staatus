import { parseHost } from '../../../../lib/tenant/host';
import { authJson } from '../../../../lib/auth/http';
import { stripeClient } from '../../../../lib/billing/stripe';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  if (parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '').kind !== 'admin') {
    return authJson({ error: 'not_found' }, 404);
  }
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !process.env.STRIPE_SECRET_KEY) return authJson({ error: 'billing_not_configured' }, 503);
  const signature = request.headers.get('stripe-signature');
  if (!signature) return authJson({ error: 'invalid_signature' }, 400);
  // Stripe payloads can include expanded invoices. Bound the raw body without
  // decoding/re-encoding it before signature verification.
  const reader = request.body?.getReader();
  if (!reader) return authJson({ error: 'invalid_request' }, 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1024 * 1024) {
        void reader.cancel().catch(() => {});
        return authJson({ error: 'body_too_large' }, 413);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { stripeClient().webhooks.constructEvent(Buffer.concat(chunks), signature, secret); }
  catch { return authJson({ error: 'invalid_signature' }, 400); }
  // Acknowledge legacy deliveries. Payments never change module access or token balances.
  return authJson({ received: true });
}
