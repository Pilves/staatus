import { asc, sql } from 'drizzle-orm';
import { createTranslator } from 'next-intl';
import { db, pool, withTenantContext } from '../../../db/client';
import { business } from '../../../db/schema/index';
import type { Tx } from '../../../db/tx';
import { addDays } from '../../../lib/dates';
import { notifyUsers } from '../../../lib/notifications/enqueue';
import { leftBy } from '../../../lib/people/left';
import { personName } from '../../../lib/people/person-name';
import en from '../../../messages/en.json';
import et from '../../../messages/et.json';
import { phoneClockOpenAt, tenantTimeZone } from '../../scheduling/server/attendance-read';
import { fromLocal, localParts } from '../../scheduling/rules/zoned';
import { attention, type Attention } from '../components/attention';
import { alertSettingsByLocation, DEFAULT_ALERT_SETTINGS, type AlertSettings } from '../server/alert-settings';
import { requireAttendanceEnabled } from '../server/module-gate';
import { listDayRows } from '../server/report';

const MINUTE_MS = 60_000;
const SCAN_INTERVAL_MS = 5 * MINUTE_MS;

type Kind = 'no_clock_in' | 'auto_closed' | 'time_differs' | 'unscheduled' | 'employee_edit';
type Differs = Extract<Attention, { reason: 'late' | 'leftEarly' | 'over' }>;

/** One alert about one attendance day: what the day view lists as employee, location and tenant-local date. */
type Due = {
  kind: Kind; employeeId: string; employeeName: string; locationId: string; locationName: string; date: string;
  differs?: Differs;
};

const key = (due: Pick<Due, 'employeeId' | 'locationId' | 'date' | 'kind'>) =>
  `${due.employeeId}/${due.locationId}/${due.date}/${due.kind}`;

/**
 * The three alerts that are reasons the day view already gives
 * (`components/attention.ts`), read from the same rows it prints for
 * yesterday and today, so an alert and the page never disagree. A missed
 * clock-in counts from the setting's minutes until the shift ends, and only
 * where clock-ins are the paid-hours source (checked by the caller): a
 * location paid from the schedule has nobody clocking in to miss. A difference
 * waits for the shift to end, so a break is never "left early".
 */
async function dueFromDays(
  tx: Tx, businessId: string, timeZone: string, now: Date, settingsAt: (locationId: string) => AlertSettings,
): Promise<Due[]> {
  const today = localParts(now, timeZone).date;
  const yesterday = addDays(today, -1);
  const rows = await listDayRows(tx, businessId, timeZone, {
    from: fromLocal(yesterday, 0, timeZone), to: fromLocal(today, 24 * 60, timeZone),
  }, now);
  const due: Due[] = [];
  for (const row of rows) {
    if (row.date !== today && row.date !== yesterday) continue;
    const settings = settingsAt(row.locationId);
    const why = attention(row, now);
    const start = row.shifts[0]?.start.getTime();
    const end = row.shifts.at(-1)?.end.getTime();
    const day = {
      employeeId: row.employeeId, employeeName: row.employeeName, locationId: row.locationId,
      locationName: row.locationName, date: row.date,
    };
    if (settings.noClockIn && why?.reason === 'noClockIn' && start !== undefined && end !== undefined
      && now.getTime() >= start + settings.noClockInMinutes * MINUTE_MS && now.getTime() < end) {
      due.push({ ...day, kind: 'no_clock_in' });
    }
    if (settings.timeDiffers && (why?.reason === 'late' || why?.reason === 'leftEarly' || why?.reason === 'over')
      && why.minutes > settings.timeDiffersMinutes && end !== undefined && now.getTime() >= end) {
      due.push({ ...day, kind: 'time_differs', differs: why });
    }
    if (settings.unscheduled && why?.reason === 'unscheduled') due.push({ ...day, kind: 'unscheduled' });
  }
  return due;
}

/**
 * The two alerts that are events rather than reasons: an `auto_close`
 * correction, and an `edit` or `create` by the entry's own employee (the day
 * view's "Edited by employee" and "Added by employee", ADR 0054; a plain
 * clock-in writes no correction). Read from the corrections of the last day,
 * since an employee may edit a week back; the day is the shift's tenant-local
 * date for a scheduled entry and the clock-in's otherwise, as the day view
 * pairs it.
 */
async function dueFromCorrections(
  tx: Tx, businessId: string, timeZone: string, now: Date, settingsAt: (locationId: string) => AlertSettings,
): Promise<Due[]> {
  const { rows } = await tx.execute<{
    kind: 'auto_close' | 'edit' | 'create'; employee_id: string; location_id: string; location_name: string;
    first_name: string; last_name: string; anchor: string;
  }>(sql`
    select c.kind, e.employee_id, e.location_id, l.name as location_name, emp.first_name, emp.last_name,
      extract(epoch from coalesce(e.scheduled_start_at, e.clocked_in_at)) as anchor
    from attendance.time_entry_correction c
    join attendance.time_entry e on e.id = c.time_entry_id and e.business_id = c.business_id
    join public.employee emp on emp.id = e.employee_id and emp.business_id = e.business_id
    join public.location l on l.id = e.location_id and l.business_id = e.business_id
    where c.business_id = ${businessId}
      and c.corrected_at > ${now.toISOString()}::timestamptz - interval '1 day'
      and (c.kind = 'auto_close' or (c.kind in ('edit', 'create') and c.corrected_by_user_id = emp.user_id))
  `);
  return rows.flatMap((row): Due[] => {
    const kind = row.kind === 'auto_close' ? 'auto_closed' : 'employee_edit';
    const settings = settingsAt(String(row.location_id));
    if (kind === 'auto_closed' ? !settings.autoClosed : !settings.employeeEdit) return [];
    return [{
      kind, employeeId: String(row.employee_id), locationId: String(row.location_id), locationName: String(row.location_name),
      employeeName: personName({ firstName: String(row.first_name), lastName: String(row.last_name) }),
      date: localParts(new Date(Number(row.anchor) * 1000), timeZone).date,
    }];
  });
}

/**
 * Owners, and the location managers `user_locations` assigns to this
 * location: the people who can open its attendance day. The leave queue's
 * recipients, keyed by the location rather than by the employee's placements.
 * A manager who has left keeps the membership (ADR 0061) but hears nothing,
 * so they are not counted as someone told.
 */
async function recipients(tx: Tx, businessId: string, locationId: string): Promise<string[]> {
  const { rows } = await tx.execute<{ user_id: string }>(sql`
    select m.user_id from public.membership m
    where m.business_id = ${businessId}
      and (m.role = 'owner' or (m.role = 'location_manager' and exists (
        select 1 from public.user_locations ul
        where ul.user_id = m.user_id and ul.business_id = m.business_id and ul.location_id = ${locationId})))
      and not exists (
        select 1 from public.employee e
        where e.business_id = m.business_id and e.user_id = m.user_id and ${leftBy('e', sql`now()`)})
  `);
  return rows.map((row) => String(row.user_id));
}

function alertText(due: Due, locale: 'en' | 'et'): string {
  const messages = locale === 'en' ? en : et;
  const t = createTranslator({ locale, messages, namespace: 'EmployeeNotifications' });
  const values = {
    event: t(`event_attendance_${due.kind}`), name: due.employeeName, location: due.locationName,
    // A calendar date, not an instant: formatted at noon UTC so no zone moves it.
    date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${due.date}T12:00:00Z`)),
  };
  if (!due.differs) return t('telegramAttendanceAlert', values);
  const day = createTranslator({ locale, messages, namespace: 'OwnerAttendance' });
  // "7 h 52 min", as the day view prints a duration.
  const h = Math.floor(due.differs.minutes / 60);
  const m = due.differs.minutes % 60;
  const duration = [...(h ? [day('hours', { h })] : []), ...(m || !h ? [day('minutes', { m })] : [])].join(' ');
  const reason = day(`reason_${due.differs.reason}`, { duration });
  return t('telegramAttendanceAlertReason', { ...values, reason });
}

/**
 * One tenant's alerts, in one transaction, only with Attendance extras (ADR
 * 0051). The `alert_sent` insert is the claim: a rerun, a restart or a second
 * worker finds the row and sends nothing, and the notifications commit with it
 * through the shared door (ADR 0057). Nobody is told about their own day.
 */
async function alertBusiness(businessId: string, now: Date): Promise<number> {
  return withTenantContext(businessId, async (tx) => {
    if (requireAttendanceEnabled()) return 0;
    const stored = await alertSettingsByLocation(tx, businessId);
    const settingsAt = (locationId: string) => stored.get(locationId) ?? DEFAULT_ALERT_SETTINGS;
    const timeZone = await tenantTimeZone(tx, businessId);
    const found = [
      ...await dueFromDays(tx, businessId, timeZone, now, settingsAt),
      ...await dueFromCorrections(tx, businessId, timeZone, now, settingsAt),
    ];
    if (found.length === 0) return 0;

    // Most of what is found on a run was sent on an earlier one; skip those
    // before any insert. The claim below still decides a race.
    const since = found.reduce((earliest, due) => (due.date < earliest ? due.date : earliest), found[0].date);
    const { rows: sent } = await tx.execute<{ employee_id: string; location_id: string; date: string; kind: Kind }>(sql`
      select employee_id, location_id, date::text as date, kind::text as kind from attendance.alert_sent
      where business_id = ${businessId} and date >= ${since}::date
    `);
    const done = new Set(sent.map((row) => key({
      employeeId: String(row.employee_id), locationId: String(row.location_id), date: String(row.date), kind: row.kind,
    })));
    const due = [...new Map(found.filter((item) => !done.has(key(item))).map((item) => [key(item), item])).values()];
    if (due.length === 0) return 0;

    // An erased person keeps their published rows (ADR 0027), and so does one
    // who has left (ADR 0061), but neither is anybody's to chase: left out
    // here, before any marker is written.
    const { rows: holders } = await tx.execute<{ id: string; user_id: string | null }>(sql`
      select e.id, e.user_id from public.employee e
      where e.business_id = ${businessId} and e.erased_at is null and not ${leftBy('e', sql`now()`)}
        and e.id = any(${sql.param([...new Set(due.map((item) => item.employeeId))])}::uuid[])
    `);
    const ownLogin = new Map(holders.map((row) => [String(row.id), row.user_id === null ? null : String(row.user_id)]));
    const phonesOn = new Map<string, boolean>();
    const audience = new Map<string, string[]>();
    let alerted = 0;
    for (const item of due) {
      if (!ownLogin.has(item.employeeId)) continue;
      if (item.kind === 'no_clock_in') {
        const place = `${item.locationId}/${item.date}`;
        if (!phonesOn.has(place)) phonesOn.set(place, await phoneClockOpenAt(tx, businessId, item.locationId, item.date));
        if (!phonesOn.get(place)) continue;
      }
      if (!audience.has(item.locationId)) audience.set(item.locationId, await recipients(tx, businessId, item.locationId));
      const userIds = audience.get(item.locationId)!.filter((userId) => userId !== ownLogin.get(item.employeeId));
      // Nobody to tell (a sole owner's own day, a location with no manager yet):
      // no marker, so `alert_sent` only ever records an alert that went out.
      if (userIds.length === 0) continue;
      const { rows: claimed } = await tx.execute(sql`
        insert into attendance.alert_sent (business_id, employee_id, location_id, date, kind)
        values (${businessId}, ${item.employeeId}, ${item.locationId}, ${item.date}::date, ${item.kind}::attendance.alert_kind)
        on conflict do nothing
        returning 1
      `);
      if (claimed.length === 0) continue;
      await notifyUsers(tx, {
        businessId,
        event: `attendance_${item.kind}`,
        payload: { employeeId: item.employeeId, locationId: item.locationId, locationName: item.locationName, date: item.date },
        userIds,
        text: (locale) => alertText(item, locale),
      });
      alerted += 1;
    }
    return alerted;
  });
}

/**
 * Manager attendance alerts (attendance spec §3b.3): every business,
 * one transaction each, like the clock reminder scan beside it. `business` is
 * the tenant root without RLS; every other read and write is under that
 * tenant's context.
 */
export async function runManagerAlertScan(now = new Date()): Promise<number> {
  const businesses = await db.select({ id: business.id }).from(business).orderBy(asc(business.id));
  let alerted = 0;
  for (const { id } of businesses) {
    if (pool.ending) break;
    try {
      alerted += await alertBusiness(id, now);
    } catch {
      if (pool.ending) break;
      process.stderr.write(`attendance_alert_scan_failed business=${id}\n`);
    }
  }
  return alerted;
}

/** Once at start (a redeploy must not miss a tick) and then every five minutes; unref'd so shutdown never waits on it. */
export function startManagerAlertScans(): void {
  const scan = () => void runManagerAlertScan().catch(() => process.stderr.write('attendance_alert_scan_failed\n'));
  scan();
  setInterval(scan, SCAN_INTERVAL_MS).unref();
}
