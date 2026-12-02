import { createTranslator } from 'next-intl';
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { withTenantContext } from '../../../../db/client';
import { employee, user } from '../../../../db/schema/index';
import { enqueueNotification } from '../../../../lib/notifications/enqueue';
import { droppedApproval } from '../cover-claims';
import { affectedBy, diffShifts, slotKey, type DiffResult, type DiffShiftRow } from '../diff';
import type { Tx } from '../../../../db/tx';
import en from '../../../../messages/en.json';
import et from '../../../../messages/et.json';
import { type ChannelPreference } from '../../../../lib/notifications/channel';

/**
 * The `scheduling-publish-notify` consumer
 * (the project documentation §3.7).
 *
 * Runs in the worker, never in the publish request: publish must not wait on
 * Telegram (§3.1 step 4). Everything below happens in one tenant transaction,
 * so a `notification_log` row and the delivery job it belongs to commit
 * together — a logged notification is never left without its delivery, and a
 * queued delivery never exists without its log row.
 */

/** One row per affected person per publish, not one per shift. */
export type PublishEvent = 'schedule_published' | 'schedule_changed' | 'schedule_cancelled';

/** What the bell and the Telegram message print; ids stay out of the copy. */
type PublishPayload = {
  periodId: string;
  startDate: string;
  endDate: string;
  locationName: string;
};

/**
 * Telegram has no request and so no locale cookie: the text is rendered here,
 * at enqueue time, from the recipient's own `user.locale` (ADR 0015). Null is
 * an account that never chose one, and this is an Estonian product.
 */
function telegramText(event: PublishEvent, payload: PublishPayload, locale: string | null): string {
  const language = locale === 'en' ? 'en' : 'et';
  const t = createTranslator({
    locale: language,
    messages: language === 'en' ? en : et,
    namespace: 'EmployeeNotifications',
  });
  return t('telegram', {
    event: t(`event_${event}`),
    location: payload.locationName,
    from: payload.startDate,
    to: payload.endDate,
  });
}

type Account = {
  userId: string;
  notificationChannel: ChannelPreference;
  notificationPreferences: unknown;
  telegramChatId: number | null;
  locale: string | null;
};

/**
 * Notifies everyone the publish affected, diff-driven against the last version
 * whose alerts went out: `previous_version_id` — the published period the
 * draft was branched from — or, when that version was superseded while its
 * alerts were held (`CHANGE_ALERT_HOLD_SECONDS`), the nearest ancestor that
 * was notified. A burst of republishes is one alert per person, on the net
 * change: a shift moved and moved back tells nobody.
 *
 * A first version tells everyone working it `schedule_published`. A next
 * version tells only the people whose shifts it added, changed or removed
 * (§3.7): `schedule_changed` while they still work the period,
 * `schedule_cancelled` when the replaced version was all they had. Someone
 * whose shifts are all as they were hears nothing — a next version starts as
 * a copy (§3.1), so telling everyone would announce one change to the whole
 * team. A person cannot be told twice about one publish. `review.ts` counts
 * the same people for the publish button, against the same baseline.
 */
export async function notifyPublishedSchedule(
  job: { businessId: string; periodId: string },
): Promise<void> {
  const { businessId, periodId } = job;

  await withTenantContext(businessId, async (tx) => {
    // Claims the version: the row lock serializes concurrent deliveries, and a
    // version superseded while held (the newer version's job tells the net
    // change) or already notified (a pg-boss retry of a job that did its work)
    // returns nothing.
    const meta = await tx.execute<{
      start_date: string; end_date: string; previous_version_id: string | null; location_name: string;
    }>(sql`
      update scheduling.schedule_period p set notified_at = now()
      from public.location l
      where p.id = ${periodId} and p.business_id = ${businessId}
        and p.status = 'published' and p.notified_at is null
        and l.id = p.location_id and l.business_id = p.business_id
      returning
        to_char(p.start_date, 'YYYY-MM-DD') as start_date,
        to_char(p.end_date, 'YYYY-MM-DD') as end_date,
        p.previous_version_id,
        l.name as location_name
    `);
    const period = meta.rows[0];
    if (!period) return;

    const chain = await versionsSinceNotified(tx, businessId, period.previous_version_id);
    const baselineId = chain.find((row) => row.notified)?.id ?? null;
    const shifts = await tx.execute<{
      period_id: string; id: string; location_id: string; role_id: string;
      starts_at: string; ends_at: string; is_manual_override: boolean; break_minutes: number; employee_id: string | null;
    }>(sql`
      select
        s.period_id, s.id, s.location_id, s.role_id,
        extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at,
        s.is_manual_override,
        s.break_minutes,
        ${coveringHolder} as employee_id
      from scheduling.shift s
      left join scheduling.shift_assignment a
        on a.shift_id = s.id and a.business_id = s.business_id
      left join public.employee e
        on e.id = a.employee_id and e.business_id = s.business_id
      where s.business_id = ${businessId}
        and s.period_id in (${periodId}, ${baselineId ?? periodId})
    `);

    const published: DiffShiftRow[] = [];
    const replaced: DiffShiftRow[] = [];
    for (const row of shifts.rows) {
      const entry: DiffShiftRow = {
        shiftId: String(row.id),
        locationId: String(row.location_id),
        roleId: String(row.role_id),
        // Epochs for the same reason as the generator's loader: Drizzle hands
        // timestamps back in Postgres' text form, which `new Date` does not
        // parse portably.
        start: new Date(Number(row.starts_at) * 1000),
        end: new Date(Number(row.ends_at) * 1000),
        // A new break changes the hours the shift pays, so its holder is told (ADR 0059).
        breakMinutes: Number(row.break_minutes),
        employeeId: row.employee_id === null ? null : String(row.employee_id),
        isManualOverride: Boolean(row.is_manual_override),
      };
      (String(row.period_id) === periodId ? published : replaced).push(entry);
    }

    const working = new Set(published.flatMap((row) => (row.employeeId ? [row.employeeId] : [])));
    const events = new Map<string, PublishEvent>();
    if (baselineId) {
      // A confirmed Ask to cover already told its person `cover_confirmed`,
      // and a closed approval its taker `swap_closed` (ADR 0068): the shift
      // either gave or took is not announced again. Any other change to their
      // shifts still is.
      const diff = await withoutAnnounced(tx, businessId, {
        periodId, replacedId: period.previous_version_id!, periodIds: chain.map((row) => row.id),
      }, diffShifts(published, replaced));
      for (const employeeId of affectedBy(diff)) {
        events.set(employeeId, working.has(employeeId) ? 'schedule_changed' : 'schedule_cancelled');
      }
    } else {
      // With no previous version nothing about this range can have changed, so
      // everyone working it is simply told it exists. Diffing against an empty
      // side would report the whole first schedule as a change.
      for (const employeeId of working) events.set(employeeId, 'schedule_published');
    }
    if (events.size === 0) return;

    // An employee with no platform login has nowhere to be notified:
    // `notification_log.recipient_user_id` is the identity, and the join drops
    // them. They still appear on the schedule; they are told off-platform.
    const accounts = await tx
      .select({
        employeeId: employee.id,
        userId: user.id,
        notificationChannel: user.notificationChannel,
        notificationPreferences: user.notificationPreferences,
        telegramChatId: user.telegramChatId,
        locale: user.locale,
      })
      .from(employee)
      .innerJoin(user, eq(user.id, employee.userId))
      .where(and(eq(employee.businessId, businessId), inArray(employee.id, [...events.keys()])));
    const byEmployee = new Map<string, Account>(
      accounts.map(({ employeeId, ...account }) => [employeeId, account]),
    );

    const payload: PublishPayload = {
      periodId,
      startDate: period.start_date,
      endDate: period.end_date,
      locationName: period.location_name,
    };

    for (const [employeeId, event] of events) {
      const account = byEmployee.get(employeeId);
      if (!account) continue;
      await enqueueNotification(tx, { businessId, event, payload, account,
        text: telegramText(event, payload, account.locale) });
    }
  });
}

/**
 * Who a shift's assignment puts on it, as every coverage read counts it: an
 * erased holder of a shift that has not started covers nothing (ADR 0027), so
 * the shift reads as open. The published row keeps them and the next draft
 * left them off, so their slot is no change and the person who fills it is
 * not their replacement. One rule for the alert sent here and the count
 * `review.ts` shows; over a shift `s`, its assignment `a` and holder `e`.
 */
export const coveringHolder = sql`case when e.erased_at is not null and lower(s.time_range) > now() then null else a.employee_id end`;

/**
 * The versions behind `previousVersionId` back to the last one whose alerts
 * went out, that one included; none notified means nobody has been told about
 * this range yet, which is a first publish.
 */
export async function versionsSinceNotified(
  tx: Tx, businessId: string, previousVersionId: string | null,
): Promise<{ id: string; notified: boolean }[]> {
  if (!previousVersionId) return [];
  return (await tx.execute<{ id: string; notified: boolean }>(sql`
    with recursive chain as (
      select id, previous_version_id, notified_at from scheduling.schedule_period
      where business_id = ${businessId} and id = ${previousVersionId}
      union all
      select p.id, p.previous_version_id, p.notified_at from scheduling.schedule_period p
      join chain c on p.id = c.previous_version_id
      where p.business_id = ${businessId} and c.notified_at is null
    )
    select id, notified_at is not null as notified from chain
  `)).rows;
}

/**
 * `diff` less what an earlier notice already announced, one rule for the alert
 * sent here and the count `review.ts` shows before publishing:
 * - each added or newly filled assignment a confirmed cover request on a shift
 *   of `periodIds` gave its person (`cover_confirmed`);
 * - each assignment an approved claim or swap gave its taker that publishing
 *   `periodId` over `replacedId` takes away (`swap_closed`, `closedApprovals`):
 *   the taker is left out as the shift's previous holder, while whoever the
 *   new version puts there is still told.
 * The result is only for `affectedBy`; the review lists the full diff.
 */
export async function withoutAnnounced(
  tx: Tx, businessId: string, versions: { periodId: string; replacedId: string; periodIds: string[] }, diff: DiffResult,
): Promise<DiffResult> {
  const { periodIds } = versions;
  if (periodIds.length === 0) return diff;
  const covered = await announcedSlots(tx, sql`
    select r.employee_id, ${slotColumns}
    from scheduling.cover_request r
    join scheduling.shift s on s.id = r.shift_id and s.business_id = r.business_id
    where r.business_id = ${businessId} and r.status = 'confirmed'
      and s.period_id = any(${sql.param(periodIds)}::uuid[])
  `);
  const closed = await closedApprovals(tx, businessId, versions);
  /** Takes one announcement of `employeeId` on the entry's slot, if any is left. */
  const take = (keys: Map<string, number>, employeeId: string | null, entry: Parameters<typeof slotKey>[0]) => {
    if (employeeId === null) return false;
    const key = `${employeeId}\u0000${slotKey(entry)}`;
    const left = keys.get(key) ?? 0;
    if (left === 0) return false;
    keys.set(key, left - 1);
    return true;
  };
  const untaken = <T extends DiffResult['changed'][number] | DiffResult['unfilled'][number]>(entry: T): T =>
    take(closed, entry.previousEmployeeId, entry) ? { ...entry, previousEmployeeId: null } : entry;
  return {
    ...diff,
    added: diff.added.filter((entry) => !take(covered, entry.employeeId, entry)),
    changed: diff.changed
      .filter((entry) => entry.previousEmployeeId !== null || !take(covered, entry.employeeId, entry))
      .map(untaken),
    removed: diff.removed.filter((entry) => !take(closed, entry.employeeId, entry)),
    unfilled: diff.unfilled.map(untaken),
  };
}

const slotColumns = sql`s.location_id, s.role_id, s.break_minutes,
  extract(epoch from lower(s.time_range)) as starts_at, extract(epoch from upper(s.time_range)) as ends_at`;

/**
 * The person-and-slot keys `query` returns (`employee_id` and `slotColumns`),
 * with how many each holds.
 *
 * Confirmed cover requests on a shift of `periodIds` are the assignments their
 * `cover_confirmed` already announced. A request confirmed on an older
 * version, before the last one whose alerts went out, is not among them, so a
 * person taken off that shift and put back later is told like anyone else.
 */
async function announcedSlots(tx: Tx, query: SQL): Promise<Map<string, number>> {
  const { rows } = await tx.execute<{
    employee_id: string; location_id: string; role_id: string; starts_at: string; ends_at: string; break_minutes: number;
  }>(query);
  const keys = new Map<string, number>();
  for (const row of rows) {
    const key = `${row.employee_id}\u0000${slotKey({
      shiftId: '', locationId: String(row.location_id), roleId: String(row.role_id),
      start: new Date(Number(row.starts_at) * 1000), end: new Date(Number(row.ends_at) * 1000),
      breakMinutes: Number(row.break_minutes),
    })}`;
    keys.set(key, (keys.get(key) ?? 0) + 1);
  }
  return keys;
}

/**
 * The takers' slots of approved claims and swaps a publish closed with
 * `swap_closed`: those closed already, on a shift of `periodIds` (`cancelled`
 * while the taker still holds the shift, which only `closeDroppedApprovals`
 * leaves: any other close is of a request that never moved anyone), and,
 * read by the review before the publish, those publishing `periodId` will
 * close (`droppedApproval`).
 */
function closedApprovals(
  tx: Tx, businessId: string, { periodId, replacedId, periodIds }: { periodId: string; replacedId: string; periodIds: string[] },
): Promise<Map<string, number>> {
  return announcedSlots(tx, sql`
    select r.target_employee_id as employee_id, ${slotColumns}
    from scheduling.shift_swap_request r
    join scheduling.shift s on s.id = r.shift_id and s.business_id = r.business_id
    join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
    where r.business_id = ${businessId} and s.period_id = any(${sql.param(periodIds)}::uuid[])
      and ((r.status = 'cancelled' and a.employee_id = r.target_employee_id)
        or (${droppedApproval(periodId, replacedId)}))
  `);
}
