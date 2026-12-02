import type { OwnerAccessError, OwnerRequest } from '../../../lib/auth/tenant-access';
import { attendanceTimeZone } from './page-read';
import { getDailyAttendance } from './report';
import { localParts } from '../../scheduling/rules/zoned';

/**
 * Reads the manager dashboard needs beyond `lib/dashboard/manager.ts`.
 * Neither adds a query of its own where a scoped one already exists: "clocked
 * in" is the T&A day report filtered to open entries, so its location scope and
 * module gate are the report's.
 */

export type ClockedInPerson = {
  entryId: string;
  name: string;
  locationName: string;
  /** `HH:mm` in the tenant zone. */
  since: string;
};

/** `enabled: false` hides the section: the tenant has no Scheduling access. */
export type ClockedIn = { enabled: false } | { enabled: true; people: ClockedInPerson[] };

export async function getClockedIn(
  request: OwnerRequest,
): Promise<ClockedIn | { error: OwnerAccessError | 'invalid_request' }> {
  const timeZone = await attendanceTimeZone(request);
  const date = localParts(new Date(), timeZone ?? 'UTC').date;
  const report = await getDailyAttendance(request, { date });
  if ('error' in report) {
    return (report.error === 'attendance_disabled' || report.error === 'subscription_required') ? { enabled: false } : { error: report.error };
  }
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: report.timeZone,
  });
  const people = report.rows
    .flatMap((row) => row.entries)
    .filter((entry) => entry.status === 'open')
    .sort((a, b) => a.clockedInAt.getTime() - b.clockedInAt.getTime())
    .map((entry) => ({
      entryId: entry.id,
      name: entry.employeeName,
      locationName: entry.locationName,
      since: time.format(entry.clockedInAt),
    }));
  return { enabled: true, people };
}

