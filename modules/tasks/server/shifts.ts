import { and, eq, isNull, sql } from 'drizzle-orm';
import { employee } from '@/db/schema';
import type { Tx } from '@/db/tx';
import { timeFormat } from '@/lib/i18n/dates';
import { requireModuleAccess } from '@/lib/modules/access';
import { personName } from '@/lib/people/person-name';
import { listPublishedShifts } from '@/modules/scheduling/server/tasks-read';

// Shift awareness (§3d.3): who works where and when, read only through
// scheduling's `tasks-read.ts` (§3d.1), on the caller's tenant transaction. A
// shift belongs to the tenant-local date it starts on, as the schedule grid
// shows it, so a night shift counts once, on its first evening.

/** A published shift, its date and times tenant-local (`YYYY-MM-DD`, `HH:mm`). */
export type ShiftOn = {
  employeeId: string;
  locationId: string;
  locationName: string;
  date: string;
  start: string;
  end: string;
  /** Ends on a later date, so on `date` it runs to midnight. */
  overnight: boolean;
  startsAt: string;
  endsAt: string;
};

/**
 * The published shifts starting on the tenant-local dates `from` to `to`,
 * earliest first. Null without Scheduling access, where every shift-aware
 * element disappears; callers that rank need to tell that from "nobody works".
 */
export async function shiftsOn(
  tx: Tx,
  businessId: string,
  timeZone: string,
  days: { from: string; to: string },
  q: { employeeId?: string; locationIds?: string[] } = {},
): Promise<ShiftOn[] | null> {
  if (requireModuleAccess('scheduling')) return null;
  const { rows } = await tx.execute(sql`
    select extract(epoch from (${days.from}::date::timestamp at time zone ${timeZone})) as from_at,
      extract(epoch from ((${days.to}::date + 1)::timestamp at time zone ${timeZone})) as to_at`);
  const [window] = rows as { from_at: string; to_at: string }[];
  const from = new Date(Number(window.from_at) * 1000);
  const to = new Date(Number(window.to_at) * 1000);
  const time = timeFormat('en-GB', timeZone);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone });
  return (await listPublishedShifts(tx, businessId, { from, to, ...q }))
    // The read matches by overlap: a shift that began the evening before is that evening's.
    .filter((shift) => Date.parse(shift.startsAt) >= from.getTime())
    .map((shift) => {
      const startsAt = new Date(shift.startsAt);
      const endsAt = new Date(shift.endsAt);
      const on = date.format(startsAt);
      return {
        employeeId: shift.employeeId,
        locationId: shift.locationId,
        locationName: shift.locationName,
        date: on,
        start: time.format(startsAt),
        end: time.format(endsAt),
        overnight: date.format(endsAt) !== on,
        startsAt: shift.startsAt,
        endsAt: shift.endsAt,
      };
    });
}

export type DayShifts = { date: string; people: { employeeId: string; name: string; start: string; end: string }[] };

/**
 * §3d.4 `getProjectBoard`: for each day of the week, who works at the location,
 * by start and then name. Empty without Scheduling access. An erased person is
 * not shown as working.
 */
export async function weekShifts(
  tx: Tx,
  businessId: string,
  timeZone: string,
  locationId: string,
  week: { from: string; to: string },
): Promise<DayShifts[]> {
  const shifts = await shiftsOn(tx, businessId, timeZone, week, { locationIds: [locationId] });
  if (shifts === null) return [];
  const ids = [...new Set(shifts.map((shift) => shift.employeeId))];
  const people = ids.length === 0 ? [] : await tx
    .select({ id: employee.id, firstName: employee.firstName, lastName: employee.lastName })
    .from(employee)
    .where(and(eq(employee.businessId, businessId), isNull(employee.erasedAt), sql`${employee.id} = any(${sql.param(ids)}::uuid[])`));
  const names = new Map(people.map((person) => [person.id, personName(person)]));
  const working = shifts.filter((shift) => names.has(shift.employeeId)).sort((x, y) =>
    Date.parse(x.startsAt) - Date.parse(y.startsAt) || names.get(x.employeeId)!.localeCompare(names.get(y.employeeId)!));
  return Array.from({ length: 7 }, (_, offset) => {
    const date = new Date(Date.parse(`${week.from}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    return {
      date,
      people: working.filter((shift) => shift.date === date).map((shift) => ({
        employeeId: shift.employeeId, name: names.get(shift.employeeId)!, start: shift.start, end: shift.end,
      })),
    };
  });
}
