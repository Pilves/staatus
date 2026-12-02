import { sql } from 'drizzle-orm';
import { calendarTokenResolver } from './connection';
import { withTenantContext } from '../../../../db/client';
import { isCalendarConfigured } from '../../../../lib/calendar/auth';
import { deleteEvent, insertEvent, patchEvent, type CalendarEvent } from '../../../../lib/calendar/events';
import { staatusLink } from '../../../../lib/calendar/link';
import { googleColorId } from '../../../../lib/people/person-color';

/**
 * Publishing a period onto its location's team calendar
 * (the project documentation §3.5).
 *
 * The rule the whole module exists for: insert, update or delete **only what
 * changed**, never delete-and-recreate. Recreating an event drops its guests
 * and re-notifies every employee about a shift that did not move.
 *
 * Shift ids do not survive a new version of a period — publishing supersedes
 * the previous version and its shifts keep their own ids — so a `calendar_sync`
 * row is paired to the new shift occupying the same **slot** (location, role,
 * exact time range), the same way `modules/scheduling/server/diff.ts` matches the review
 * diff. Pairing on ids alone would delete and re-insert every event on every
 * publish.
 *
 * Google is never called inside a database transaction: the claim, each
 * recorded outcome and the release are their own short `withTenantContext`
 * transactions, so a crash mid-run leaves the events that did land recorded,
 * and the retry picks up from there instead of duplicating them.
 */

/**
 * How long a `running` claim may stand before another run may take it over.
 * Same reasoning as the generator's claim (`modules/scheduling/server/generator/run.ts`):
 * a worker that dies between claim and release would otherwise lock the period
 * out of calendar sync forever. Well above the queue's 120-second job expiry.
 */
const STALE_CLAIM = '15 minutes';

type DesiredShift = {
  shiftId: string;
  calendarId: string;
  slot: string;
  event: CalendarEvent;
  /** The person's Google `colorId`, null when they have no colour. */
  colorId: string | null;
};

type ExistingRow = {
  id: string;
  shiftId: string;
  calendarId: string;
  eventId: string | null;
  synced: boolean;
  slot: string;
  /** The `colorId` this app last sent, null when it never coloured the event. */
  colorId: string | null;
};

/** `row` on an insert may hold an event on a calendar the location left. */
export type CalendarAction =
  | { kind: 'insert'; desired: DesiredShift; row: ExistingRow | null }
  | { kind: 'patch'; desired: DesiredShift; row: ExistingRow; eventId: string }
  | { kind: 'delete'; desired: null; row: ExistingRow };

export type CalendarSyncOutcome = {
  /** `locked` is another run holding the period; `skipped` is nothing to do. */
  status: 'synced' | 'locked' | 'skipped';
  inserted: number;
  updated: number;
  deleted: number;
};

const slotKey = (locationId: string, roleId: string, startsAt: number, endsAt: number): string =>
  `${locationId}\u0000${roleId}\u0000${startsAt}\u0000${endsAt}`;

/**
 * What to send to Google, from the period's shifts and everything
 * `calendar_sync` already records for this location and date range.
 *
 * Pure, so every rule below is testable without a database or a network.
 */
export function planCalendarActions(desired: DesiredShift[], existing: ExistingRow[]): CalendarAction[] {
  // A row already pointing at this exact shift wins, so a re-run pairs with
  // itself and only a genuinely new version falls back to the slot.
  const wanted = new Set(desired.map((d) => d.shiftId));
  const paired = new Map<string, ExistingRow>();
  const bySlot = new Map<string, ExistingRow[]>();
  for (const row of existing) {
    if (wanted.has(row.shiftId)) {
      paired.set(row.shiftId, row);
      continue;
    }
    const group = bySlot.get(row.slot);
    if (group) group.push(row);
    else bySlot.set(row.slot, [row]);
  }

  const actions: CalendarAction[] = [];
  const used = new Set<string>();
  for (const d of desired) {
    const row = paired.get(d.shiftId) ?? bySlot.get(d.slot)?.shift() ?? null;
    if (row) used.add(row.id);

    if (row === null || row.eventId === null || row.calendarId !== d.calendarId) {
      // No event yet, or the location moved to another calendar: the event has
      // to be created where it now belongs. The old one is deleted first.
      actions.push({ kind: 'insert', desired: d, row });
    } else if (row.shiftId !== d.shiftId || !row.synced || row.colorId !== d.colorId) {
      actions.push({ kind: 'patch', desired: d, row, eventId: row.eventId });
    }
    // Otherwise the event is on the calendar and the shift behind it cannot
    // have changed — a published schedule is never modified in place — so
    // there is nothing to send. The person's colour is the one thing that
    // changes outside a publish, and it is compared on its own above.
  }

  for (const row of existing) {
    if (!used.has(row.id)) actions.push({ kind: 'delete', desired: null, row });
  }
  return actions;
}

/**
 * The body to send. `colorId` is sent only when the person has a colour, or
 * as null to clear one this app set earlier; an event this app never coloured
 * gets no `colorId` at all, so a colour picked by hand in Google survives.
 */
export function eventBody(desired: DesiredShift, row: ExistingRow | null): CalendarEvent {
  if (desired.colorId !== null) return { ...desired.event, colorId: desired.colorId };
  return row?.colorId ? { ...desired.event, colorId: null } : desired.event;
}

/**
 * Claims the period. The row status is the lock (§3.5 "Concurrency"): the
 * `where` on the conflict target is what makes it atomic, so two workers
 * holding the same job produce one run and one `locked`.
 */
async function claimPeriod(businessId: string, periodId: string): Promise<'claimed' | 'locked' | 'skipped'> {
  return withTenantContext(businessId, async (tx) => {
    const period = await tx.execute(sql`
      select status from scheduling.schedule_period
      where id = ${periodId} and business_id = ${businessId}
    `);
    // A draft has no business on anyone's calendar, and a superseded period
    // has already been replaced by the version that follows it.
    if (String(period.rows[0]?.status ?? '') !== 'published') return 'skipped' as const;

    const claimed = await tx.execute(sql`
      insert into scheduling.calendar_sync_job (business_id, period_id, sync_status, started_at)
      values (${businessId}, ${periodId}, 'running', now())
      on conflict (period_id) do update
        set sync_status = 'running', started_at = now(), finished_at = null
        where calendar_sync_job.sync_status <> 'running'
          or calendar_sync_job.started_at is null
          or calendar_sync_job.started_at < now() - ${STALE_CLAIM}::interval
      returning id
    `);
    return claimed.rows.length === 1 ? ('claimed' as const) : ('locked' as const);
  });
}

async function releaseJob(businessId: string, periodId: string, status: 'idle' | 'failed'): Promise<void> {
  await withTenantContext(businessId, (tx) => tx.execute(sql`
    update scheduling.calendar_sync_job
    set sync_status = ${status}, finished_at = now()
    where period_id = ${periodId} and business_id = ${businessId}
  `));
}

/**
 * Both sides of the diff in one tenant transaction.
 *
 * Only assigned shifts are wanted: §3.5 says each event names the employee, so
 * an open shift has nothing to name and stays off the calendar — the manager
 * sees it on the review screen, which is where §3.1 requires it. A location
 * without `gcal_calendar_id` is not integrated and drops out of the join.
 */
async function loadPlan(
  businessId: string,
  periodId: string,
): Promise<{ desired: DesiredShift[]; existing: ExistingRow[] }> {
  return withTenantContext(businessId, async (tx) => {
    const shifts = await tx.execute(sql`
      select
        s.id,
        s.location_id,
        s.role_id,
        extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at,
        l.gcal_calendar_id,
        r.name as role_name,
        e.first_name,
        e.last_name,
        e.gcal_email,
        e.calendar_mode,
        e.color
      from scheduling.shift s
      join public.location l on l.id = s.location_id and l.business_id = s.business_id
      join public.role r on r.id = s.role_id and r.business_id = s.business_id
      join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
      join public.employee e on e.id = a.employee_id and e.business_id = s.business_id
      where s.business_id = ${businessId}
        and s.period_id = ${periodId}
        and l.gcal_calendar_id is not null
      order by lower(s.time_range), s.id
    `);

    // Every version of this period, not only this one: the rows that carry the
    // events currently on the calendar belong to the version being superseded.
    const rows = await tx.execute(sql`
      select
        c.id,
        c.shift_id,
        c.gcal_calendar_id,
        c.gcal_event_id,
        c.gcal_color_id,
        c.sync_status,
        s.location_id,
        s.role_id,
        extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at
      from scheduling.calendar_sync c
      join scheduling.shift s on s.id = c.shift_id and s.business_id = c.business_id
      join scheduling.schedule_period p on p.id = s.period_id and p.business_id = s.business_id
      join scheduling.schedule_period cur
        on cur.id = ${periodId}
        and cur.business_id = ${businessId}
        and cur.location_id = p.location_id
        and cur.start_date = p.start_date
        and cur.end_date = p.end_date
      where c.business_id = ${businessId}
      order by c.shift_id
    `);

    const business = await tx.execute(sql`select subdomain from public.business where id = ${businessId}`);
    const description = staatusLink(String(business.rows[0]?.subdomain), '/employee/calendar');

    const desired: DesiredShift[] = shifts.rows.map((r) => {
      const startsAt = Number(r.starts_at) * 1000;
      const endsAt = Number(r.ends_at) * 1000;
      return {
        shiftId: String(r.id),
        calendarId: String(r.gcal_calendar_id),
        slot: slotKey(String(r.location_id), String(r.role_id), startsAt, endsAt),
        event: {
          summary: `${String(r.first_name)} ${String(r.last_name)} — ${String(r.role_name)}`,
          start: { dateTime: new Date(startsAt).toISOString() },
          end: { dateTime: new Date(endsAt).toISOString() },
          // No `gcal_email` is not an error (§3.5): the shift is on the team
          // calendar and simply has no guest.
          attendees: [],
          // Existing events keep their old body until the shift changes: the
          // plan compares slots, not event content.
          description,
        },
        colorId: googleColorId(r.color === null ? null : String(r.color)),
      };
    });

    const existing: ExistingRow[] = rows.rows.map((r) => ({
      id: String(r.id),
      shiftId: String(r.shift_id),
      calendarId: String(r.gcal_calendar_id),
      eventId: r.gcal_event_id === null ? null : String(r.gcal_event_id),
      synced: String(r.sync_status) === 'synced',
      slot: slotKey(String(r.location_id), String(r.role_id), Number(r.starts_at) * 1000, Number(r.ends_at) * 1000),
      colorId: r.gcal_color_id === null ? null : String(r.gcal_color_id),
    }));

    return { desired, existing };
  });
}

/** Records the event this shift now has, moving the row onto it if needed. */
async function recordSynced(
  businessId: string,
  row: ExistingRow | null,
  desired: DesiredShift,
  eventId: string,
): Promise<void> {
  await withTenantContext(businessId, (tx) => (row
    ? tx.execute(sql`
        update scheduling.calendar_sync
        set shift_id = ${desired.shiftId},
            gcal_calendar_id = ${desired.calendarId},
            gcal_event_id = ${eventId},
            gcal_color_id = ${desired.colorId},
            sync_status = 'synced',
            last_synced_at = now()
        where id = ${row.id} and business_id = ${businessId}
      `)
    : tx.execute(sql`
        insert into scheduling.calendar_sync
          (business_id, shift_id, gcal_calendar_id, gcal_event_id, gcal_color_id, sync_status, last_synced_at)
        values (${businessId}, ${desired.shiftId}, ${desired.calendarId}, ${eventId}, ${desired.colorId}, 'synced', now())
        on conflict (shift_id) do update
        set gcal_calendar_id = excluded.gcal_calendar_id,
            gcal_event_id = excluded.gcal_event_id,
            gcal_color_id = excluded.gcal_color_id,
            sync_status = 'synced',
            last_synced_at = now()
      `)));
}

/** §3.5: a failed sync is logged, not lost — "retry all failed" re-sends it. */
async function recordFailed(
  businessId: string,
  row: ExistingRow | null,
  desired: DesiredShift | null,
): Promise<void> {
  if (!row && !desired) return;
  await withTenantContext(businessId, (tx) => (row
    ? tx.execute(sql`
        update scheduling.calendar_sync set sync_status = 'failed'
        where id = ${row.id} and business_id = ${businessId}
      `)
    : tx.execute(sql`
        insert into scheduling.calendar_sync (business_id, shift_id, gcal_calendar_id, sync_status)
        values (${businessId}, ${desired!.shiftId}, ${desired!.calendarId}, 'failed')
        on conflict (shift_id) do update set sync_status = 'failed'
      `)));
}

async function dropRow(businessId: string, row: ExistingRow): Promise<void> {
  await withTenantContext(businessId, (tx) => tx.execute(sql`
    delete from scheduling.calendar_sync where id = ${row.id} and business_id = ${businessId}
  `));
}

/**
 * Syncs one published period. Throws when any event failed, which is what
 * makes pg-boss retry the job with the queue's exponential backoff — the
 * publish that enqueued it is long since committed and never waits on this.
 */
export async function syncPeriodCalendar(businessId: string, periodId: string): Promise<CalendarSyncOutcome> {
  const idle: CalendarSyncOutcome = { status: 'skipped', inserted: 0, updated: 0, deleted: 0 };
  // A deployment with no service account is not a failure to retry.
  if (!isCalendarConfigured()) return idle;

  const claim = await claimPeriod(businessId, periodId);
  if (claim !== 'claimed') return { ...idle, status: claim === 'locked' ? 'locked' : 'skipped' };

  let failures = 0;
  const outcome: CalendarSyncOutcome = { status: 'synced', inserted: 0, updated: 0, deleted: 0 };
  try {
    const { desired, existing } = await loadPlan(businessId, periodId);
    const actions = planCalendarActions(desired, existing);
    if (actions.length === 0) {
      await releaseJob(businessId, periodId, 'idle');
      return outcome;
    }

    const token = calendarTokenResolver(businessId);
    for (const action of actions) {
      try {
        if (action.kind === 'insert') {
          // Only reached when the stored event sits on a calendar the location
          // no longer uses; there is nothing to patch on the new one.
          if (action.row?.eventId) await deleteEvent(await token(action.row.calendarId), action.row.calendarId, action.row.eventId);
          const eventId = await insertEvent(await token(action.desired.calendarId), action.desired.calendarId, eventBody(action.desired, null));
          await recordSynced(businessId, action.row, action.desired, eventId);
          outcome.inserted += 1;
        } else if (action.kind === 'patch') {
          await patchEvent(await token(action.desired.calendarId), action.desired.calendarId, action.eventId, eventBody(action.desired, action.row));
          await recordSynced(businessId, action.row, action.desired, action.eventId);
          outcome.updated += 1;
        } else {
          if (action.row.eventId) await deleteEvent(await token(action.row.calendarId), action.row.calendarId, action.row.eventId);
          await dropRow(businessId, action.row);
          outcome.deleted += 1;
        }
      } catch {
        // One rejected event does not abandon the rest of the schedule.
        failures += 1;
        await recordFailed(businessId, action.row, action.desired);
      }
    }
  } catch (error) {
    await releaseJob(businessId, periodId, 'failed').catch(() => {});
    throw error;
  }

  await releaseJob(businessId, periodId, failures > 0 ? 'failed' : 'idle');
  if (failures > 0) throw new Error('calendar_sync_failed');
  return outcome;
}
