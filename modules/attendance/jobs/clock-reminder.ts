import { asc, sql } from 'drizzle-orm';
import { createTranslator } from 'next-intl';
import { db, pool, withTenantContext } from '../../../db/client';
import { business } from '../../../db/schema/index';
import type { Tx } from '../../../db/tx';
import { notifyUsers } from '../../../lib/notifications/enqueue';
import en from '../../../messages/en.json';
import et from '../../../messages/et.json';
import { listPublishedShifts, phoneClockOpenAt, tenantTimeZone } from '../../scheduling/server/attendance-read';
import { localParts } from '../../scheduling/rules/zoned';
import { requireAttendanceEnabled } from '../server/module-gate';

const MINUTE_MS = 60_000;
const SCAN_INTERVAL_MS = 5 * MINUTE_MS;

/** HeyBegin's values: no clock-in a quarter of an hour into a shift, still clocked in two hours after it ended. */
export const CLOCK_IN_REMINDER_AFTER_MINUTES = 15;
export const CLOCK_OUT_REMINDER_AFTER_MINUTES = 120;

type Kind = 'clock_in' | 'clock_out';
type Due = {
  kind: Kind; employeeId: string; userId: string; shiftId: string;
  locationId: string; locationName: string; startsAt: Date; endsAt: Date;
};

const clock = (at: Date, timeZone: string) => {
  const { minutes } = localParts(at, timeZone);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
};

/**
 * Published shifts running now that started at least the threshold ago, whose
 * holder has no open entry (they are working, whatever it is bound to) and no
 * entry for this shift's start. The start, not the shift id, is what a next
 * version keeps; a shift that has ended can no longer be clocked into, so it is
 * skipped rather than reminded late.
 */
async function dueClockIns(tx: Tx, businessId: string, now: Date): Promise<Due[]> {
  const shifts = (await listPublishedShifts(tx, businessId, { from: now, to: new Date(now.getTime() + 1) }))
    .filter((shift) => Date.parse(shift.startsAt) <= now.getTime() - CLOCK_IN_REMINDER_AFTER_MINUTES * MINUTE_MS);
  if (shifts.length === 0) return [];
  const { rows } = await tx.execute<{ shift_id: string; user_id: string }>(sql`
    select c.shift_id, e.user_id
    from unnest(
      ${sql.param(shifts.map((s) => s.shiftId))}::uuid[],
      ${sql.param(shifts.map((s) => s.employeeId))}::uuid[],
      ${sql.param(shifts.map((s) => s.startsAt))}::timestamptz[]
    ) as c(shift_id, employee_id, starts_at)
    join public.employee e on e.id = c.employee_id and e.business_id = ${businessId}
    where e.erased_at is null and e.user_id is not null
      and not exists (
        select 1 from attendance.time_entry t
        where t.business_id = ${businessId} and t.employee_id = c.employee_id and t.status <> 'voided'
          and (t.status = 'open' or t.scheduled_start_at = c.starts_at))
      and not exists (
        select 1 from attendance.clock_reminder r
        where r.business_id = ${businessId} and r.employee_id = c.employee_id and r.kind = 'clock_in' and r.scheduled_at = c.starts_at)
  `);
  const users = new Map(rows.map((row) => [String(row.shift_id), String(row.user_id)]));
  return shifts.filter((s) => users.has(s.shiftId)).map((s) => ({
    kind: 'clock_in', employeeId: s.employeeId, userId: users.get(s.shiftId)!, shiftId: s.shiftId,
    locationId: s.locationId, locationName: s.locationName, startsAt: new Date(s.startsAt), endsAt: new Date(s.endsAt),
  }));
}

/**
 * Entries still open the threshold after the end of the shift they were
 * clocked against. The entry's own snapshot of that shift is read, so a next
 * version that replaced the shift does not hide it; auto-close ends the window.
 */
async function dueClockOuts(tx: Tx, businessId: string, now: Date): Promise<Due[]> {
  const { rows } = await tx.execute<{
    employee_id: string; user_id: string; shift_id: string; location_id: string; location_name: string; starts_at: string; ends_at: string;
  }>(sql`
    select t.employee_id, e.user_id, t.shift_id, t.location_id, l.name as location_name,
      extract(epoch from t.scheduled_start_at) as starts_at, extract(epoch from t.scheduled_end_at) as ends_at
    from attendance.time_entry t
    join public.employee e on e.id = t.employee_id and e.business_id = t.business_id
    join public.location l on l.id = t.location_id and l.business_id = t.business_id
    where t.business_id = ${businessId} and t.status = 'open' and t.kind = 'scheduled'
      and t.scheduled_end_at <= ${now.toISOString()}::timestamptz - make_interval(mins => ${CLOCK_OUT_REMINDER_AFTER_MINUTES})
      and e.erased_at is null and e.user_id is not null
      and not exists (
        select 1 from attendance.clock_reminder r
        where r.business_id = t.business_id and r.employee_id = t.employee_id and r.kind = 'clock_out' and r.scheduled_at = t.scheduled_end_at)
  `);
  return rows.map((row) => ({
    kind: 'clock_out', employeeId: String(row.employee_id), userId: String(row.user_id), shiftId: String(row.shift_id),
    locationId: String(row.location_id), locationName: String(row.location_name),
    startsAt: new Date(Number(row.starts_at) * 1000), endsAt: new Date(Number(row.ends_at) * 1000),
  }));
}

/**
 * One tenant's reminders, in one transaction. Only with Attendance extras
 * (ADR 0051), and only where the shift's work is paid from clock-ins by ADR
 * 0051's phone rule on its local start date. The marker insert is the claim: a
 * rerun, a restart or a second worker finds the row and sends nothing, and the
 * notification commits with it through scheduling's door (ADR 0057).
 */
async function remindBusiness(businessId: string, now: Date): Promise<number> {
  return withTenantContext(businessId, async (tx) => {
    if (requireAttendanceEnabled()) return 0;
    const due = [...await dueClockIns(tx, businessId, now), ...await dueClockOuts(tx, businessId, now)];
    if (due.length === 0) return 0;
    const timeZone = await tenantTimeZone(tx, businessId);
    const phonesOn = new Map<string, boolean>();
    let sent = 0;
    for (const row of due) {
      const date = localParts(row.startsAt, timeZone).date;
      const key = `${row.locationId}/${date}`;
      if (!phonesOn.has(key)) phonesOn.set(key, await phoneClockOpenAt(tx, businessId, row.locationId, date));
      if (!phonesOn.get(key)) continue;
      const scheduledAt = row.kind === 'clock_in' ? row.startsAt : row.endsAt;
      const { rows: claimed } = await tx.execute(sql`
        insert into attendance.clock_reminder (business_id, employee_id, kind, scheduled_at)
        values (${businessId}, ${row.employeeId}, ${row.kind}::attendance.clock_reminder_kind, ${scheduledAt.toISOString()}::timestamptz)
        on conflict do nothing
        returning 1
      `);
      if (claimed.length === 0) continue;
      const payload = {
        shiftId: row.shiftId, date, startTime: clock(row.startsAt, timeZone), endTime: clock(row.endsAt, timeZone),
        locationName: row.locationName,
      };
      await notifyUsers(tx, {
        businessId, event: `${row.kind}_reminder`, payload, userIds: [row.userId],
        text: (locale) => {
          const t = createTranslator({ locale, messages: locale === 'en' ? en : et, namespace: 'EmployeeNotifications' });
          const values = {
            location: row.locationName, from: payload.startTime, to: payload.endTime,
            date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone }).format(row.startsAt),
          };
          return row.kind === 'clock_in'
            ? t('telegramClockIn', { event: t('event_clock_in_reminder'), ...values })
            : t('telegramClockOut', { event: t('event_clock_out_reminder'), ...values });
        },
      });
      sent += 1;
    }
    return sent;
  });
}

/**
 * Clock reminders (attendance spec §3b.3): every business, one
 * transaction each, like the shift reminder scan. `business` is the tenant
 * root without RLS; every other read and write is under that tenant's context.
 */
export async function runClockReminderScan(now = new Date()): Promise<number> {
  const businesses = await db.select({ id: business.id }).from(business).orderBy(asc(business.id));
  let sent = 0;
  for (const { id } of businesses) {
    if (pool.ending) break;
    try {
      sent += await remindBusiness(id, now);
    } catch {
      if (pool.ending) break;
      process.stderr.write(`clock_reminder_scan_failed business=${id}\n`);
    }
  }
  return sent;
}

/** Once at start (a redeploy must not miss a tick) and then every five minutes; unref'd so shutdown never waits on it. */
export function startClockReminderScans(): void {
  const scan = () => void runClockReminderScan().catch(() => process.stderr.write('clock_reminder_scan_failed\n'));
  scan();
  setInterval(scan, SCAN_INTERVAL_MS).unref();
}
