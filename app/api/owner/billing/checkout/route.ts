import type { NextRequest } from 'next/server';
import Stripe from 'stripe';
import { authJson, isSameOrigin, readAuthJson } from '../../../../../lib/auth/http';
import { createCheckout } from '../../../../../lib/billing/service';
import { billingResponse } from '../../../../../lib/billing/http';
import { logAdminFailure } from '../../../../../lib/logging';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'forbidden' }, 403);
  const body = await readAuthJson(request);
  if ('error' in body) return body.error;
  try { return billingResponse(await createCheckout(request, body.data)); }
  catch (error) {
    // Provider messages can contain customer data. Log only a fixed event.
    logAdminFailure('ownerBillingCheckout');
    const configuration = error instanceof Stripe.errors.StripeInvalidRequestError ||
      error instanceof Stripe.errors.StripeAuthenticationError || error instanceof Stripe.errors.StripePermissionError;
    return authJson({ error: configuration ? 'billing_not_configured' : 'billing_unavailable' }, 503);
  }
}
