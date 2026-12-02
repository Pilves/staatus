import { authJson } from '@/lib/auth/http';
import { boundedQuery } from './bounded-query';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// The container healthcheck and the deploy gate read this route, so it answers
// for the app and its database only; worker liveness is /api/health/worker.
export async function GET() {
  try {
    await boundedQuery('select 1');
    return authJson({ status: 'ok', db: 'ok' });
  } catch {
    return authJson({ status: 'error', db: 'unavailable' }, 503);
  }
}
