import type { NextRequest } from 'next/server';
import { getBillingSummary } from '../../../../lib/billing/service';
import { authJson } from '../../../../lib/auth/http';
import { billingResponse } from '../../../../lib/billing/http';

export async function GET(request: NextRequest) {
  try { return billingResponse(await getBillingSummary(request)); }
  catch { return authJson({ error: 'billing_unavailable' }, 503); }
}
