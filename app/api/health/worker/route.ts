import { authJson } from '@/lib/auth/http';
import { boundedQuery } from '../bounded-query';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// The worker stamps its heartbeat every minute (lib/jobs/queue-monitor.ts), so
// five missed stamps is a dead or wedged worker. Compared on the database clock,
// the clock that wrote it. Meant for an external uptime monitor: the body says
// ok or not and nothing more, and a stale worker is a 503 so a plain status
// check alerts. Deliberately not the container healthcheck: a dead worker must
// not make Docker or the deploy gate treat the app as unhealthy.
const HEARTBEAT_QUERY = `select seen_at > now() - interval '5 minutes' as fresh
  from worker_heartbeat where name = 'worker'`;

export async function GET() {
  try {
    const [row] = await boundedQuery<{ fresh: boolean }>(HEARTBEAT_QUERY);
    if (row?.fresh) return authJson({ status: 'ok', worker: 'ok' });
    return authJson({ status: 'error', worker: 'stale' }, 503);
  } catch {
    return authJson({ status: 'error', worker: 'unavailable' }, 503);
  }
}
