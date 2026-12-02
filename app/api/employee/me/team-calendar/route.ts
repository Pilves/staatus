import type { NextRequest } from 'next/server';
import { authJson } from '@/lib/auth/http';
import { listTeamCalendar, TEAM_CALENDAR_DAYS } from '@/modules/scheduling/server/team-calendar';

/** One bounded block, under the same employee access and tenant scope as the page. */
export async function GET(request: NextRequest) {
  const start = request.nextUrl.searchParams.get('start');
  if (!start || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !Number.isFinite(Date.parse(`${start}T00:00:00Z`))) return authJson({ error: 'invalid_request' }, 400);
  try {
    const result = await listTeamCalendar(request, { start, days: TEAM_CALENDAR_DAYS });
    return 'error' in result ? authJson(result, 403) : authJson(result);
  } catch {
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
