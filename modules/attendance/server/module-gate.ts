import type { Tx } from '@/db/tx';
import { phoneClockOpenAt } from '@/modules/scheduling/server/attendance-read';
import { requireModuleAccess } from '@/lib/modules/access';

export function requireAttendanceEnabled() {
  return requireModuleAccess('attendance') ? { error: 'attendance_disabled' as const } : null;
}

export const requireAttendanceCore = requireAttendanceEnabled;

/** Phone clocks follow the paid-hours source and the pay windows it prices. Existing open work can always finish. */
export async function requireEmployeeClock(tx: Tx, businessId: string, locationId: string, date: string) {
  const denied = requireAttendanceCore();
  if (denied) return denied;
  return await phoneClockOpenAt(tx, businessId, locationId, date) ? null : { error: 'clock_in_disabled' as const };
}
