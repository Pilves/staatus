import { createTranslator } from 'next-intl';
import { inArray, sql } from 'drizzle-orm';
import { user } from '../../../../db/schema/index';
import { enqueueNotification } from '../../../../lib/notifications/enqueue';
import { personName } from '../../../../lib/people/person-name';
import { leftBy } from '../../../../lib/people/left';
import type { PrecheckResult } from '../../rules/precheck';
import { localParts } from '../../rules/zoned';
import type { Tx } from '../../../../db/tx';
import en from '../../../../messages/en.json';
import et from '../../../../messages/et.json';

/**
 * Notifications for the two things an employee asks a manager for: a shift
 * swap or open-shift claim, and time off
 * (the project documentation §3.7).
 *
 * Unlike `publish-notify.ts` there is no worker here. A swap decision is not a
 * publish: it is one row moving, the recipients are two or three people, and
 * §3.7's ordering — the log row is written before delivery is attempted —
 * still holds because delivery is the pg-boss job the row is committed with.
 * Every writer below takes the caller's transaction, so the notification and
 * the state change commit together or not at all, and a failure here can only
 * throw, never return an error (`swaps.ts`: a returned error commits).
 */

/** `swap_*` and `leave_*` join the `schedule_*` events in `notification_log.event_type`. */
export type SwapEvent =
  /** Offered to a named colleague — §3.7 "target employee + manager". */
  | 'swap_requested'
  /** Offered to anyone eligible — §3.7 "all eligible employees by location and role". */
  | 'swap_open_posted'
  /** A colleague took the offer, so it is now the manager's to decide. */
  | 'swap_accepted'
  /** §3.7 "Swap request approved or declined → both employees". */
  | 'swap_approved'
  /**
   * The taker's side of an open offer given to them automatically (ADR 0058):
   * they never asked, so "approved" would not say what happened.
   */
  | 'swap_assigned'
  | 'swap_declined'
  /** The requester took their own offer back. */
  | 'swap_withdrawn'
  /**
   * A new version dropped the shift, so the request was closed, or did not keep
   * the person an approved claim put on it (§3.1 "Next version").
   */
  | 'swap_closed';

type LeaveEvent =
  /** A new request, so it is now a manager's to decide. */
  | 'leave_requested'
  | 'leave_approved'
  | 'leave_declined';

type RequestEvent = SwapEvent | LeaveEvent;

/**
 * What the bell and the Telegram message print. Times are already local to the
 * tenant's zone, as the publish payload's dates are: a job has no
 * request and nowhere to look a zone up again.
 */
type SwapPayload = {
  swapId: string;
  /** Set on the managers' copy of an automatic claim's approval (ADR 0055). */
  automatic?: true;
  /**
   * The rules a claim broke, on the managers' copy only (ADR 0064), so their
   * bell can say so. Rule codes, never a name.
   */
  warnings?: PrecheckResult[];
  shiftId: string;
  /** `YYYY-MM-DD` and `HH:mm` in the tenant's zone. */
  date: string;
  startTime: string;
  endTime: string;
  locationName: string;
  roleName: string;
};

type LeavePayload = {
  leaveRequestId: string;
  startDate: string;
  endDate: string;
  type: string;
};

type RequestPayload = SwapPayload | LeavePayload;

/**
 * Who took a shift automatically, for the managers' delivery text only, and
 * the rules a claim broke on the way (ADR 0064).
 */
type TakenBy = { name: string; offer: boolean; warnings: PrecheckResult[] };

/**
 * Telegram has no request, so no locale cookie, and neither `user` nor
 * `business` carries a language. English until one of them does — the same
 * limitation `publish-notify.ts` records.
 */
function telegramText(event: RequestEvent, payload: RequestPayload, locale: string | null, takenBy?: TakenBy): string {
  const language = locale === 'en' ? 'en' : 'et';
  const t = createTranslator({ locale: language, messages: language === 'en' ? en : et, namespace: 'EmployeeNotifications' });
  if (takenBy !== undefined && 'swapId' in payload) {
    const facts = { name: takenBy.name, location: payload.locationName, date: payload.date, from: payload.startTime, to: payload.endTime };
    if (!takenBy.offer && takenBy.warnings.length > 0) {
      // The sentences the manager's queue shows for the same rules.
      const rules = createTranslator({ locale: language, messages: language === 'en' ? en : et, namespace: 'OwnerSwaps' });
      return t('telegramClaimTakenWarned', { ...facts, warnings: takenBy.warnings.map((rule) => rules(`warning_${rule}`)).join(' ') });
    }
    return t(takenBy.offer ? 'telegramOfferTaken' : 'telegramClaimTaken', facts);
  }
  if (event === 'swap_assigned' && 'swapId' in payload) {
    return t('telegramAssigned', {
      event: t('event_swap_assigned'),
      location: payload.locationName,
      role: payload.roleName,
      date: payload.date,
      from: payload.startTime,
      to: payload.endTime,
    });
  }
  return 'swapId' in payload
    ? t('telegramSwap', {
      event: t(`event_${event}`),
      location: payload.locationName,
      role: payload.roleName,
      date: payload.date,
      from: payload.startTime,
      to: payload.endTime,
    })
    : t('telegramLeave', {
      event: t(`event_${event}`),
      from: payload.startDate,
      to: payload.endDate,
    });
}

/**
 * The one place a `notification_log` row is created in this module, so the
 * channel decision, the status and the delivery job cannot drift apart between
 * events, and so a change to how a row is created lands in one place.
 *
 * Runs in the caller's transaction: the row and its `telegram-deliver` job
 * commit with the state change that caused them.
 */
async function notifyRecipients(
  tx: Tx,
  businessId: string,
  event: RequestEvent,
  payload: RequestPayload,
  recipientUserIds: string[],
  takenBy?: TakenBy,
): Promise<void> {
  if (recipientUserIds.length === 0) return;

  const accounts = await tx
    .select({
      userId: user.id,
      notificationChannel: user.notificationChannel,
      notificationPreferences: user.notificationPreferences,
      locale: user.locale,
      telegramChatId: user.telegramChatId,
    })
    .from(user)
    .where(inArray(user.id, recipientUserIds));

  for (const account of accounts) {
    await enqueueNotification(tx, { businessId, event, payload, account,
      text: telegramText(event, payload, account.locale, takenBy) });
  }
}

/** `HH:mm` local, from the same `Intl` conversion the generator's rules use. */
export function clock(at: Date, timeZone: string): string {
  const { minutes } = localParts(at, timeZone);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/**
 * Who manages this shift: every owner, and every location manager assigned to
 * the shift's location. The same authority `tenantStaffAccess` grants, read the
 * other way round — an unassigned manager cannot see the request, so telling
 * them about it would be noise they could not act on.
 */
export async function managerUserIds(tx: Tx, businessId: string, locationId: string): Promise<string[]> {
  const { rows } = await tx.execute<{ user_id: string }>(sql`
    select m.user_id
    from public.membership m
    where m.business_id = ${businessId}
      and (
        m.role = 'owner'
        or (
          m.role = 'location_manager'
          and exists (
            select 1 from public.user_locations ul
            where ul.user_id = m.user_id
              and ul.business_id = m.business_id
              and ul.location_id = ${locationId}
          )
        )
      )
  `);
  return rows.map((row) => String(row.user_id));
}

/**
 * The colleagues an open offer was made to: §3.8's location and role filter
 * for people who have not left by its start (ADR 0061),
 * the same predicates `eligibleForShift` refuses a named target with. A looser
 * rule here would announce a shift to people the writer would then turn away.
 */
async function eligibleUserIds(
  tx: Tx,
  businessId: string,
  shiftId: string,
  excludeEmployeeId: string,
): Promise<string[]> {
  const { rows } = await tx.execute<{ user_id: string }>(sql`
    select e.user_id
    from public.employee e
    join scheduling.shift s on s.id = ${shiftId} and s.business_id = ${businessId}
    where e.business_id = ${businessId}
      and e.user_id is not null
      and e.id <> ${excludeEmployeeId}
      and exists (
        select 1 from public.employee_location el
        where el.employee_id = e.id
          and el.location_id = s.location_id
          and el.business_id = e.business_id
      )
      and exists (
        select 1 from public.employee_role er
        where er.employee_id = e.id
          and er.role_id = s.role_id
          and er.business_id = e.business_id
      )
      and not ${leftBy('e', sql`lower(s.time_range)`)}
  `);
  return rows.map((row) => String(row.user_id));
}

/**
 * One swap event, told to the people §3.7 names for it.
 *
 * `actorEmployeeId` is whoever caused the event; nobody is notified of their
 * own action. A manager's decision passes null — they are not an employee
 * party to the request.
 *
 * An employee with no `user_id` has nowhere to be notified:
 * `notification_log.recipient_user_id` is the login identity, so they are
 * skipped here exactly as the publish notifier skips them.
 *
 * `warnings` are the rules an automatic claim broke, named in the managers'
 * delivery text (ADR 0064).
 */
export async function notifySwapEvent(
  tx: Tx,
  businessId: string,
  swapId: string,
  event: SwapEvent,
  actorEmployeeId: string | null,
  warnings: PrecheckResult[] = [],
): Promise<void> {
  const { rows } = await tx.execute<{
    requested_by_employee_id: string; target_employee_id: string | null;
    requester_user_id: string | null; target_user_id: string | null;
    auto_approved: boolean; decided: boolean; target_first_name: string | null; target_last_name: string | null;
    shift_id: string; location_id: string; starts_at: string; ends_at: string;
    location_name: string; role_name: string; time_zone: string;
  }>(sql`
    select
      r.requested_by_employee_id,
      r.target_employee_id,
      req.user_id as requester_user_id,
      tgt.user_id as target_user_id,
      r.auto_approved,
      r.decided_at is not null as decided,
      tgt.first_name as target_first_name,
      tgt.last_name as target_last_name,
      s.id as shift_id,
      s.location_id,
      extract(epoch from lower(s.time_range)) as starts_at,
      extract(epoch from upper(s.time_range)) as ends_at,
      l.name as location_name,
      ro.name as role_name,
      b.time_zone
    from scheduling.shift_swap_request r
    join scheduling.shift s on s.id = r.shift_id and s.business_id = r.business_id
    join public.location l on l.id = s.location_id and l.business_id = s.business_id
    join public.role ro on ro.id = s.role_id and ro.business_id = s.business_id
    join public.business b on b.id = r.business_id
    join public.employee req
      on req.id = r.requested_by_employee_id and req.business_id = r.business_id
    left join public.employee tgt
      on tgt.id = r.target_employee_id and tgt.business_id = r.business_id
    where r.id = ${swapId} and r.business_id = ${businessId}
  `);
  const facts = rows[0];
  if (!facts) return;

  const requesterEmployeeId = String(facts.requested_by_employee_id);
  const targetEmployeeId = facts.target_employee_id === null ? null : String(facts.target_employee_id);
  const shiftId = String(facts.shift_id);
  // An open offer given automatically (ADR 0058), not a claim: the taker never
  // asked, so they are told they were given it rather than "approved".
  const assigned = event === 'swap_approved' && facts.auto_approved === true
    && targetEmployeeId !== null && targetEmployeeId !== requesterEmployeeId;

  const recipients = new Set<string>();
  const addParty = (userId: string | null, employeeId: string | null) => {
    if (userId !== null && employeeId !== null && employeeId !== actorEmployeeId) {
      recipients.add(String(userId));
    }
  };
  const addManagers = async () => {
    for (const id of await managerUserIds(tx, businessId, String(facts.location_id))) {
      recipients.add(id);
    }
  };

  switch (event) {
    case 'swap_requested':
      addParty(facts.target_user_id, targetEmployeeId);
      await addManagers();
      break;
    case 'swap_open_posted':
      for (const id of await eligibleUserIds(tx, businessId, shiftId, requesterEmployeeId)) {
        recipients.add(id);
      }
      break;
    case 'swap_accepted':
      addParty(facts.requester_user_id, requesterEmployeeId);
      await addManagers();
      break;
    case 'swap_approved':
    case 'swap_declined':
    case 'swap_closed':
      addParty(facts.requester_user_id, requesterEmployeeId);
      if (!assigned) addParty(facts.target_user_id, targetEmployeeId);
      // An approved claim or swap a publish closed (`closeDroppedApprovals`): the
      // managers are told too, since the schedule they published took a
      // person off a shift they had been given.
      if (event === 'swap_closed' && facts.decided === true) await addManagers();
      break;
    case 'swap_withdrawn':
      addParty(facts.target_user_id, targetEmployeeId);
      await addManagers();
      break;
  }

  const timeZone = facts.time_zone;
  const start = new Date(Number(facts.starts_at) * 1000);
  const end = new Date(Number(facts.ends_at) * 1000);

  const payload: SwapPayload = {
    swapId,
    shiftId,
    date: localParts(start, timeZone).date,
    startTime: clock(start, timeZone),
    endTime: clock(end, timeZone),
    locationName: String(facts.location_name),
    roleName: String(facts.role_name),
  };
  await notifyRecipients(tx, businessId, event, payload, [...recipients]);
  if (assigned && facts.target_user_id !== null) {
    recipients.add(String(facts.target_user_id));
    await notifyRecipients(tx, businessId, 'swap_assigned', payload, [String(facts.target_user_id)]);
  }

  // An automatic claim that approved itself (ADR 0055), or an open offer given
  // automatically (ADR 0058): the managers who would have decided are told who
  // took the shift, and any rule the claim broke (ADR 0064), under the same
  // event and so the same "Swaps" row of their choices. The taker is the
  // request's target, the claimant for a claim. The name is only in the
  // delivery text, never the logged payload, which erasure does not rewrite;
  // the bell reads it from the request. The rule codes name nobody, so they
  // are logged for the managers' bell.
  if (event === 'swap_approved' && facts.auto_approved === true) {
    const managers = (await managerUserIds(tx, businessId, String(facts.location_id)))
      .filter((id) => !recipients.has(id));
    const name = personName({ firstName: String(facts.target_first_name), lastName: String(facts.target_last_name) });
    const logged: SwapPayload = { ...payload, automatic: true, ...(warnings.length > 0 ? { warnings } : {}) };
    await notifyRecipients(tx, businessId, event, logged, managers, { name, offer: assigned, warnings });
  }
}

/**
 * The people whose leave queue lists this employee: every owner, and every
 * location manager assigned to a location the employee is placed at — the
 * scope `employeeScope` gives `listLeaveRequests`, read the other way round.
 */
async function leaveManagerUserIds(tx: Tx, businessId: string, employeeId: string): Promise<string[]> {
  const { rows } = await tx.execute<{ user_id: string }>(sql`
    select m.user_id
    from public.membership m
    where m.business_id = ${businessId}
      and (
        m.role = 'owner'
        or (
          m.role = 'location_manager'
          and exists (
            select 1 from public.user_locations ul
            join public.employee_location el
              on el.location_id = ul.location_id and el.business_id = ul.business_id
            where ul.user_id = m.user_id
              and ul.business_id = m.business_id
              and el.employee_id = ${employeeId}
          )
        )
      )
  `);
  return rows.map((row) => String(row.user_id));
}

/**
 * §3.7 "Leave request submitted → owners + managers of the employee's
 * locations". An owner or manager who asked for their own leave is not told
 * about it.
 */
export async function notifyLeaveRequested(
  tx: Tx,
  businessId: string,
  submitted: { id: string; employeeId: string; startDate: string; endDate: string; type: string },
  requesterUserId: string,
): Promise<void> {
  const recipients = (await leaveManagerUserIds(tx, businessId, submitted.employeeId))
    .filter((id) => id !== requesterUserId);
  await notifyRecipients(tx, businessId, 'leave_requested', {
    leaveRequestId: submitted.id,
    startDate: submitted.startDate,
    endDate: submitted.endDate,
    type: submitted.type,
  }, recipients);
}

/**
 * §3.7 "Leave request approved or declined → requesting employee". A
 * withdrawal has nothing to notify: `leave_status` has no `cancelled`, so the
 * row and its exceptions are gone.
 */
export async function notifyLeaveDecision(
  tx: Tx,
  businessId: string,
  decided: { id: string; employeeId: string; status: 'approved' | 'declined'; startDate: string; endDate: string; type: string },
): Promise<void> {
  const { rows } = await tx.execute<{ user_id: string | null }>(sql`
    select user_id from public.employee
    where id = ${decided.employeeId} and business_id = ${businessId}
  `);
  const userId = rows[0]?.user_id;
  if (!userId) return;

  await notifyRecipients(
    tx,
    businessId,
    decided.status === 'approved' ? 'leave_approved' : 'leave_declined',
    {
      leaveRequestId: decided.id,
      startDate: decided.startDate,
      endDate: decided.endDate,
      type: decided.type,
    },
    [String(userId)],
  );
}
