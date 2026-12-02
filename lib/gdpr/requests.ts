import { and, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { createTranslator } from 'next-intl';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { employee, employeePhoto, employeeInvitation, employeeLocation, employeeRole, employeeTaxProfile, employeeHoursAllowance, gdprErasureRequests, leaveRequest, membership, shift, shiftAssignment, shiftSwapRequest, user } from '../../db/schema/index';
import { anonymiseSubject } from './anonymise';
import { attendanceLocations } from '../../modules/attendance/server/portability';
import { tasksLocations } from '../../modules/tasks/server/portability';
import { closeRequestsOfErased } from '../../modules/scheduling/server/swaps';
import { withdrawCoverOfErased } from '../../modules/scheduling/server/cover';
import { enqueueNotification } from '../notifications/enqueue';
import { uuidPattern } from '../people/input';
import { employeeScope, inLocationScope, tenantStaffAccess, type OwnerAccessError, type OwnerRequest, type TenantStaffAccess } from '../auth/tenant-access';
import type { Tx } from '../../db/tx';
import en from '../../messages/en.json';
import et from '../../messages/et.json';

// Article 17: personal fields are overwritten, the row stays
// (the project documentation §2.5).
export const ERASED = '[deleted]';

export type ErasureRequestSummary = {
  id: string;
  employeeId: string;
  requestedAt: string;
  fulfilledAt: string | null;
  requestedByUserId: string | null;
  withdrawnAt: string | null;
  withdrawnByUserId: string | null;
};

type ErasureError = OwnerAccessError | 'invalid_request' | 'invalid_id' | 'unknown_employee';

const erasureInput = z.object({ employeeId: z.string().regex(uuidPattern) }).strict();

const columns = {
  id: gdprErasureRequests.id,
  employeeId: gdprErasureRequests.employeeId,
  requestedAt: gdprErasureRequests.requestedAt,
  fulfilledAt: gdprErasureRequests.fulfilledAt,
  requestedByUserId: gdprErasureRequests.requestedByUserId,
  withdrawnAt: gdprErasureRequests.withdrawnAt,
  withdrawnByUserId: gdprErasureRequests.withdrawnByUserId,
};

type ErasureRow = {
  id: string;
  employeeId: string;
  requestedAt: Date;
  fulfilledAt: Date | null;
  requestedByUserId: string | null;
  withdrawnAt: Date | null;
  withdrawnByUserId: string | null;
};

/**
 * Among `employeeIds`, those whose export and erasure only an owner carries
 * out (owner decision and review 2026-10-26). For a location
 * manager that is anyone whose records reach past their locations: placed at,
 * assigned a shift at, clocked in at or given a tip at a location they do not
 * run, now or before (an owner's manual assignment elsewhere is only a
 * warning, so history can sit anywhere). It is also anyone whose login is an
 * owner or manager here: erasing that record changes their access, and their
 * notification log carries other locations' events. Task records count too,
 * and one in a business-wide project lies at no location of theirs, so it
 * makes the person the owner's (tasks.md §3d.6). None for an owner.
 */
export async function ownerOnlyAmong(tx: Tx, access: TenantStaffAccess, employeeIds: string[]): Promise<Set<string>> {
  if (access.locationIds === 'all' || employeeIds.length === 0) return new Set();
  const { businessId } = access;
  const placed = await tx.select({ employeeId: employeeLocation.employeeId, locationId: employeeLocation.locationId }).from(employeeLocation)
    .where(and(eq(employeeLocation.businessId, businessId), inArray(employeeLocation.employeeId, employeeIds)));
  const assigned = await tx.selectDistinct({ employeeId: shiftAssignment.employeeId, locationId: shift.locationId }).from(shiftAssignment)
    .innerJoin(shift, and(eq(shift.id, shiftAssignment.shiftId), eq(shift.businessId, shiftAssignment.businessId)))
    .where(and(eq(shiftAssignment.businessId, businessId), inArray(shiftAssignment.employeeId, employeeIds)));
  const worked = await attendanceLocations(tx, businessId, employeeIds);
  const tasked = await tasksLocations(tx, businessId, employeeIds);
  const staff = await tx.select({ id: employee.id }).from(employee)
    .innerJoin(membership, and(eq(membership.userId, employee.userId), eq(membership.businessId, employee.businessId)))
    .where(and(eq(employee.businessId, businessId), inArray(employee.id, employeeIds), inArray(membership.role, ['owner', 'location_manager'])));
  const ownerOnly = new Set(staff.map((row) => row.id));
  for (const row of [...placed, ...assigned, ...worked, ...tasked]) {
    if (row.locationId === null || !inLocationScope(access, row.locationId)) ownerOnly.add(row.employeeId);
  }
  return ownerOnly;
}

/**
 * Whether the caller may carry out an export, an erasure or a withdrawal for
 * one person: always for an owner; for a location manager only for one of
 * their people that `ownerOnlyAmong` leaves to them. The person's row is
 * locked first. A placement, assignment, time entry or tip references it, so
 * none can be added before the caller's transaction ends, and what is read
 * here is what the caller then acts on.
 */
export async function managerMayAct(tx: Tx, access: TenantStaffAccess, employeeId: string): Promise<'ok' | 'not_found' | 'forbidden'> {
  if (access.locationIds === 'all') return 'ok';
  const person = and(eq(employee.id, employeeId), eq(employee.businessId, access.businessId));
  await tx.select({ id: employee.id }).from(employee).where(person).for('update');
  const [theirs] = await tx.select({ id: employee.id }).from(employee).where(and(person, employeeScope(access, employee.id)));
  if (!theirs) return 'not_found';
  return (await ownerOnlyAmong(tx, access, [employeeId])).size > 0 ? 'forbidden' : 'ok';
}

/**
 * A manager recorded a request: the business's owners are told by email,
 * whatever their notification choices, because the 30-day clock is running,
 * the platform's 25-day alert reaches the operator rather than them, and only
 * they can carry it out for someone shared. The text names nobody, so no copy
 * of the subject's name outlives an erasure in the log or the job.
 */
async function notifyOwnersOfRequest(tx: Tx, businessId: string, requestId: string) {
  const owners = await tx.select({
    userId: user.id, notificationChannel: user.notificationChannel, notificationPreferences: user.notificationPreferences,
    locale: user.locale, telegramChatId: user.telegramChatId,
  }).from(membership).innerJoin(user, eq(user.id, membership.userId))
    .where(and(eq(membership.businessId, businessId), eq(membership.role, 'owner')));
  for (const owner of owners) {
    const locale = owner.locale === 'en' ? 'en' : 'et';
    const t = createTranslator({ locale, messages: locale === 'en' ? en : et, namespace: 'Gdpr' });
    await enqueueNotification(tx, {
      businessId, event: 'erasure_requested', payload: { requestId }, account: owner, text: t('ownerNotice'), channels: ['email'],
    });
  }
}

function summary(row: ErasureRow): ErasureRequestSummary {
  return {
    ...row,
    requestedAt: row.requestedAt.toISOString(),
    fulfilledAt: row.fulfilledAt?.toISOString() ?? null,
    withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
  };
}

/**
 * Takes the person off every draft shift that has not started (ADR 0027), and
 * with `from`, only off those starting at or after it: the date someone left
 * (ADR 0061). Erasure's and a departure's one removal. It lives beside
 * erasure because People may not import a module (module-boundaries test).
 * The shift stays, open, and the review lists it as a gap; a shift that has
 * started, and every published row, keeps them.
 *
 * The caller has updated the person's row first, so a writer that locked it
 * before has committed and one that locks it later sees the change. The drafts
 * are share-locked and their status rechecked, so a publish in flight is either
 * waited for (and its period then skipped) or waits for this.
 */
export async function removeFromFutureDrafts(tx: Tx, businessId: string, employeeId: string, from?: SQL): Promise<void> {
  const fromThen = from ? sql`and lower(a.time_range) >= ${from}` : sql``;
  await tx.execute(sql`
    with drafts as (
      select p.id
      from scheduling.schedule_period p
      where p.business_id = ${businessId}
        and p.status in ('draft', 'generating')
        and exists (
          select 1 from scheduling.shift_assignment a
          where a.period_id = p.id and a.business_id = p.business_id
            and a.employee_id = ${employeeId} and lower(a.time_range) > now()
            ${fromThen}
        )
      order by p.id
      for share
    )
    delete from scheduling.shift_assignment a
    using drafts d
    where a.period_id = d.id
      and a.business_id = ${businessId}
      and a.employee_id = ${employeeId}
      and lower(a.time_range) > now()
      ${fromThen}
  `);
}

/**
 * Overwrites every personal field §2.5 names and severs the login link, leaving
 * the row itself queryable. Scheduling's half of an erasure, and the only place
 * it lives; callers reach it through `anonymiseSubject` in
 * `lib/gdpr/anonymise.ts`, so subject fulfilment and the retention sweep can
 * never drift apart or miss a module.
 *
 * Free-text notes are part of it. A leave note and a swap note are written by a
 * person about a shift and routinely name one, and no rule can tell which text
 * does; erasure would be incomplete with the name still sitting in `note`. They
 * are overwritten with the same sentinel rather than nulled, because a null
 * reads as "nobody wrote one" and the row is retained, not deleted.
 *
 * Which rows: a leave note belongs to the employee who requested the leave. A
 * swap note is written by the requester but is on a record with two parties, so
 * it is anonymised when the erased employee is EITHER of them — a note on a swap
 * offered *to* them is as likely to name them as one they wrote. The cost is a
 * colleague's own words on that row, which erasure destroys either way. A
 * shift note belongs to whoever holds that shift.
 */
export async function anonymiseEmployee(tx: Tx, businessId: string, employeeId: string) {
  // Serialize history deletion with every writer that records this holder.
  await tx.execute(sql`select id from public.employee where business_id=${businessId} and id=${employeeId} for update`);
  // History snapshots can identify a holder even after an assignment is erased.
  await tx.execute(sql`delete from scheduling.calendar_history h where h.business_id=${businessId}
    and (h.user_id = (select user_id from public.employee where id=${employeeId} and business_id=${businessId})
      or exists (select 1 from jsonb_array_elements(h.steps) step
        where step->'before'->>'employeeId'=${employeeId} or step->'after'->>'employeeId'=${employeeId}))`);
  await tx.update(employee)
    .set({
      firstName: ERASED,
      lastName: ERASED,
      email: ERASED,
      phone: ERASED,
      dateOfBirth: ERASED,
      gcalEmail: ERASED,
      calendarMode: 'off',
      // A kiosk PIN is a credential of the person; nothing may clock them in again.
      kioskPinHash: null,
      // `user` is global and may serve other businesses, so the identity row
      // is left alone and the link to it is dropped instead (§2.5).
      userId: null,
      erasedAt: new Date(),
    })
    .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId)));

  // The employee update above serializes photo writes with erasure. Delete
  // after taking that lock so a concurrent upload cannot restore the portrait.
  await tx.delete(employeePhoto)
    .where(and(eq(employeePhoto.businessId, businessId), eq(employeePhoto.employeeId, employeeId)));

  // An erased person is no longer on the roster. Eligibility everywhere — the
  // generator, the shift panel, open shifts, swaps — is read off these links,
  // so dropping them is what keeps "[deleted]" from being scheduled again.
  // Past assignments are history and stay.
  await tx.delete(employeeLocation)
    .where(and(eq(employeeLocation.businessId, businessId), eq(employeeLocation.employeeId, employeeId)));
  await tx.delete(employeeRole)
    .where(and(eq(employeeRole.businessId, businessId), eq(employeeRole.employeeId, employeeId)));

  // The net pay estimate's tax settings (ADR 0034) feed a labelled estimate,
  // not an accounting record, and `pensionAge` restates the date of birth
  // overwritten above, so the row goes (owner decision, 2026-09-30). Their past
  // periods then show "not calculated"; the employee row and `pay_rate` stay.
  await tx.delete(employeeTaxProfile)
    .where(and(eq(employeeTaxProfile.businessId, businessId), eq(employeeTaxProfile.employeeId, employeeId)));

  // Approval history remains, but its free-text reason is personal data.
  await tx.update(employeeHoursAllowance).set({ reason: ERASED })
    .where(and(eq(employeeHoursAllowance.businessId, businessId), eq(employeeHoursAllowance.employeeId, employeeId)));

  // A shift note is written for whoever works the shift, so on every
  // shift they hold it is free text about them, like a leave note, in every
  // version: a note is no shift change (§3.1), so a published row is not
  // rescheduled by this. Before the draft delete below, which would hide the
  // shifts still to come that the notes were written for.
  await tx.execute(sql`
    update scheduling.shift s set note = ${ERASED}
    from scheduling.shift_assignment a
    where a.shift_id = s.id and a.business_id = s.business_id
      and a.business_id = ${businessId} and a.employee_id = ${employeeId}
      and s.note is not null
  `);

  // Work still to come in a draft is not history (ADR 0027): the person comes
  // off every draft shift that has not started, which is open again and listed
  // as a gap. After the update above, so a writer that locked this row before
  // it has committed and one that locks it later finds it erased.
  await removeFromFutureDrafts(tx, businessId, employeeId);

  // An undecided swap or claim is future work too: closed, so no approval can
  // put them back on a published schedule or its next version.
  await closeRequestsOfErased(tx, businessId, employeeId);
  // So is an undecided Ask to cover: withdrawn, so no confirmation can put
  // them on the next version's draft (ADR 0068).
  await withdrawCoverOfErased(tx, businessId, employeeId);

  // The invitation records the address the link was sent to, so it is
  // anonymised like the rest. A LIVE one is also revoked: its token would
  // otherwise re-attach a login to the row this just detached.
  await tx.update(employeeInvitation)
    .set({ email: ERASED, tokenHash: null })
    .where(and(
      eq(employeeInvitation.businessId, businessId),
      eq(employeeInvitation.employeeId, employeeId),
    ));
  await tx.update(employeeInvitation)
    .set({ revokedAt: new Date() })
    .where(and(
      eq(employeeInvitation.businessId, businessId),
      eq(employeeInvitation.employeeId, employeeId),
      isNull(employeeInvitation.acceptedAt),
      isNull(employeeInvitation.revokedAt),
    ));

  await tx.update(leaveRequest)
    .set({ note: ERASED })
    .where(and(
      eq(leaveRequest.businessId, businessId),
      eq(leaveRequest.employeeId, employeeId),
      isNotNull(leaveRequest.note),
    ));

  await tx.update(shiftSwapRequest)
    .set({ note: ERASED })
    .where(and(
      eq(shiftSwapRequest.businessId, businessId),
      or(
        eq(shiftSwapRequest.requestedByEmployeeId, employeeId),
        eq(shiftSwapRequest.targetEmployeeId, employeeId),
      ),
      isNotNull(shiftSwapRequest.note),
    ));
}

/**
 * The log. A location manager sees the requests about people at their
 * locations; once fulfilled, the person is at none (erasure drops their
 * locations), so the request leaves the manager's log and stays in the owner's.
 */
export async function listErasureRequests(
  request: OwnerRequest,
): Promise<{ requests: ErasureRequestSummary[] } | { error: ErasureError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;

  const rows = await withTenantContext(access.businessId, (tx) => tx
    .select(columns)
    .from(gdprErasureRequests)
    .where(and(eq(gdprErasureRequests.businessId, access.businessId), employeeScope(access, gdprErasureRequests.employeeId)))
    .orderBy(desc(gdprErasureRequests.requestedAt), desc(gdprErasureRequests.id)));
  return { requests: rows.map(summary) };
}

/** The caller's people whose data only an owner downloads or erases (`ownerOnlyAmong`); none for an owner. */
export async function ownerOnlySubjects(request: OwnerRequest): Promise<{ employeeIds: string[] } | { error: OwnerAccessError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (access.locationIds === 'all') return { employeeIds: [] };
  return withTenantContext(access.businessId, async (tx) => {
    const people = await tx.select({ id: employee.id }).from(employee)
      .where(and(eq(employee.businessId, access.businessId), employeeScope(access, employee.id)));
    return { employeeIds: [...await ownerOnlyAmong(tx, access, people.map((row) => row.id))] };
  });
}

/**
 * Opens the legal record. The 25-day alert is measured from `requested_at`.
 *
 * One live row (open or fulfilled) per employee is a database constraint, so
 * a second request for the same person returns the live one instead of
 * failing: Article 17 is one request about one subject, and the SLA runs from
 * the first time they asked, not from the click that repeated it. The returned
 * record may therefore already be fulfilled — which is the honest answer when
 * the retention sweep or an earlier request got there first. A withdrawn
 * request was cancelled and does not count: filing again opens a new record,
 * and its clock starts then.
 */
export async function createErasureRequest(
  request: OwnerRequest,
  input: unknown,
): Promise<{ request: ErasureRequestSummary } | { error: ErasureError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = erasureInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    const [subject] = await tx.select({ id: employee.id }).from(employee)
      .where(and(eq(employee.id, parsed.data.employeeId), eq(employee.businessId, access.businessId), employeeScope(access, employee.id)));
    if (!subject) return { error: 'unknown_employee' as const };

    const [created] = await tx.insert(gdprErasureRequests)
      .values({
        businessId: access.businessId,
        employeeId: parsed.data.employeeId,
        requestedByUserId: access.userId,
      })
      .onConflictDoNothing({ target: gdprErasureRequests.employeeId, where: isNull(gdprErasureRequests.withdrawnAt) })
      .returning(columns);
    if (created) {
      if (access.role === 'location_manager') await notifyOwnersOfRequest(tx, access.businessId, created.id);
      return { request: summary(created) };
    }

    const [existing] = await tx.select(columns).from(gdprErasureRequests)
      .where(and(
        eq(gdprErasureRequests.employeeId, parsed.data.employeeId),
        eq(gdprErasureRequests.businessId, access.businessId),
        isNull(gdprErasureRequests.withdrawnAt),
      ));
    // The conflicting row can be another transaction's, still uncommitted, or
    // withdrawn by one that committed since the insert, so this read may find
    // nothing the insert already refused to write. Nothing truthful can be
    // returned about a record that is mid-flight elsewhere: the route turns
    // this into 503, which the form renders as "we could not confirm whether
    // the change was saved" — the accurate answer, and the only one that needs
    // no new copy. Retrying lands on the committed row, or files a new one.
    if (!existing) throw new Error('erasure_request_conflict');
    return { request: summary(existing) };
  });
}

/** Rolls the erasure back, anonymisation included, when its request was withdrawn first. */
class WithdrawnDuringErasure extends Error {}

/**
 * Fulfils the request: every personal field on the employee is overwritten and
 * the login link is severed, so the row can no longer identify anyone, while
 * assignments, hours and leave stay queryable. Hard deletion is forbidden.
 *
 * Idempotent — a second call overwrites the same values and keeps the original
 * `fulfilled_at`, because the SLA is met once, not again on every retry.
 *
 * A withdrawn request is not carried out by anyone, including one withdrawn
 * while this runs: see the final update. A location manager erases
 * only someone `managerMayAct` leaves to them, checked under the person's lock.
 */
export async function fulfilErasureRequest(
  request: OwnerRequest,
  requestId: string,
): Promise<{ request: ErasureRequestSummary } | { error: ErasureError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(requestId)) return { error: 'invalid_id' };

  try {
    return await withTenantContext(access.businessId, async (tx) => {
      const [open] = await tx.select(columns).from(gdprErasureRequests)
        .where(and(eq(gdprErasureRequests.id, requestId), eq(gdprErasureRequests.businessId, access.businessId)));
      if (!open || open.withdrawnAt) return { error: 'not_found' as const };
      const allowed = await managerMayAct(tx, access, open.employeeId);
      if (allowed !== 'ok') return { error: allowed };

      // Every module, not only this one: `lib/gdpr/anonymise.ts` is where the
      // platform's erasure fans out.
      await anonymiseSubject(tx, access.businessId, open.employeeId);

      // The read above took no lock, so a withdrawal may have committed since.
      // Under READ COMMITTED this WHERE is rechecked on the row version a
      // concurrent writer leaves, so whichever of erasure and withdrawal
      // commits first wins; `withdrawErasureRequest` guards the other way.
      const [fulfilled] = await tx.update(gdprErasureRequests)
        .set({ fulfilledAt: new Date() })
        .where(and(
          eq(gdprErasureRequests.id, requestId),
          eq(gdprErasureRequests.businessId, access.businessId),
          isNull(gdprErasureRequests.fulfilledAt),
          isNull(gdprErasureRequests.withdrawnAt),
        ))
        .returning(columns);
      if (fulfilled) return { request: summary(fulfilled) };
      // Already fulfilled is the idempotent retry, or a concurrent erasure
      // that won: return that record. Withdrawn means the withdrawal won.
      const [current] = await tx.select(columns).from(gdprErasureRequests)
        .where(and(eq(gdprErasureRequests.id, requestId), eq(gdprErasureRequests.businessId, access.businessId)));
      if (!current?.fulfilledAt || current.withdrawnAt) throw new WithdrawnDuringErasure();
      return { request: summary(current) };
    });
  } catch (error) {
    if (error instanceof WithdrawnDuringErasure) return { error: 'not_found' };
    throw error;
  }
}

/**
 * Cancels a mistakenly-filed request. Available only while `fulfilled_at` is
 * null — an owner who fat-fingered "Request erasure" on the wrong person has
 * no other way to stop the 25/30-day clock. This never touches anonymisation
 * and never un-erases anything (impossible once fulfilled, which is why the
 * guard below excludes it); the row is kept, marked withdrawn, exactly as
 * §2.5 requires for the request log itself. `withdrawnByUserId` is this
 * function's audit trail, the same attribution `requestedByUserId` already is.
 *
 * An owner withdraws any open request. A location manager withdraws only one
 * they filed, about someone `managerMayAct` leaves to them. The withdrawn row
 * stays in the log but no longer counts as the person's request: they can be
 * requested again, the alert passes the row by, and the retention sweep treats
 * them like anyone without a request.
 */
export async function withdrawErasureRequest(
  request: OwnerRequest,
  requestId: string,
): Promise<{ request: ErasureRequestSummary } | { error: ErasureError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(requestId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    if (access.locationIds !== 'all') {
      const [filed] = await tx.select(columns).from(gdprErasureRequests)
        .where(and(eq(gdprErasureRequests.id, requestId), eq(gdprErasureRequests.businessId, access.businessId)));
      if (!filed) return { error: 'not_found' as const };
      const allowed = await managerMayAct(tx, access, filed.employeeId);
      if (allowed !== 'ok') return { error: allowed };
      if (filed.requestedByUserId !== access.userId) return { error: 'forbidden' as const };
    }
    // Rechecked on the row a concurrent erasure commits, so an erasure that
    // commits first wins and this is `not_found` (`fulfilErasureRequest`).
    const [withdrawn] = await tx.update(gdprErasureRequests)
      .set({ withdrawnAt: new Date(), withdrawnByUserId: access.userId })
      .where(and(
        eq(gdprErasureRequests.id, requestId),
        eq(gdprErasureRequests.businessId, access.businessId),
        isNull(gdprErasureRequests.fulfilledAt),
        isNull(gdprErasureRequests.withdrawnAt),
      ))
      .returning(columns);
    if (!withdrawn) return { error: 'not_found' as const };
    return { request: summary(withdrawn) };
  });
}
