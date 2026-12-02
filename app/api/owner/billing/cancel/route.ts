import type { NextRequest } from 'next/server';
import { authJson, isSameOrigin, readAuthJson } from '../../../../../lib/auth/http';
import { billingResponse } from '../../../../../lib/billing/http';
import { stopMonthlySupport } from '../../../../../lib/billing/service';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'forbidden' }, 403);
  const input = await readAuthJson(request);
  if ('error' in input) return input.error;
  try { return billingResponse(await stopMonthlySupport(request, input.data)); }
  catch { return authJson({ error: 'billing_unavailable' }, 503); }
}
