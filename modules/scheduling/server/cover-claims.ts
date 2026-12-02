import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../../../db/tx';
import { notifyCover } from './notifications/cover-notify';
import { notifySwapEvent } from './notifications/request-notify';

// Ask to cover and open-shift claims on the same shift (ADR 0068
// amendment): whichever fills the shift first closes the other. Both sides run
// under the published shift's row lock (`lockShift`), which every writer of a
// claim or a cover request takes, so one of them commits first and the other
// then reads what it did. Kept apart from `cover.ts` and `swaps.ts`, which
// import each other's dependencies.

/**
 * Shift `d` of a later version is a copy of shift `s`: the same slot
 * (location, role, exact times), or the same lineage however the draft
 * retimed it. What a claim on `s` reaches in the next draft
 * (`approveInNextDraft`) and keeps at publish.
 */
export const draftCopy = sql`d.business_id = s.business_id and (d.lineage_id = s.lineage_id
  or (d.location_id = s.location_id and d.role_id = s.role_id and d.time_range = s.time_range))`;

/** `employeeId` works a copy of shift `s` (`draftCopy`) in version `periodId`. */
export const holdsCopy = (periodId: string, employeeId: SQL) => sql`exists (
  select 1 from scheduling.shift d
  join scheduling.shift_assignment da on da.shift_id = d.id and da.business_id = d.business_id
  where d.period_id = ${periodId} and ${draftCopy} and da.employee_id = ${employeeId}
)`;

/**
 * Request `r` is an approval on shift `s` of `supersededId`, whose taker still
 * holds it as assignment `a`, that publishing `periodId` closes
 * (`closeDroppedApprovals`): the shift has not started and the taker works no
 * copy of it in `periodId`. The publish review reads the same rule before the
 * publish (`withoutAnnounced`).
 */
export const droppedApproval = (periodId: string, supersededId: string) => sql`r.status = 'approved'
  and s.id = r.shift_id and s.business_id = r.business_id and s.period_id = ${supersededId}
  and a.employee_id = r.target_employee_id and lower(s.time_range) > now()
  and not ${holdsCopy(periodId, sql`r.target_employee_id`)}`;

/**
 * The published open shift `s` is already filled in the next version, so a
 * claim on it is refused and it is not offered: approving one would put a
 * person on the published shift whom publishing the draft then drops. Filled
 * means the next version's draft has copies of `s` (`draftCopy`: the same
 * slot, or the same lineage however retimed) and none of them is open,
 * whoever filled them (a confirmed Ask to cover, Find someone, a quick fill,
 * the generator), or that draft holds the person a confirmed Ask to cover on
 * `s` named, or the next version is being generated, whose result nobody can
 * read yet. A shift the draft dropped is not filled; publishing then closes
 * the claim with a notice (`closeDroppedApprovals`). Undoing the assignment in
 * the draft opens the shift to claims again.
 */
export const filledInNextDraft = sql`exists (
  select 1 from scheduling.schedule_period n
  where n.previous_version_id = s.period_id and n.business_id = s.business_id
    and (n.status = 'generating' or (n.status = 'draft' and (
      exists (
        select 1 from scheduling.cover_request c
        join scheduling.shift d
          on d.period_id = n.id and d.business_id = s.business_id
          and d.location_id = s.location_id and d.role_id = s.role_id and d.time_range = s.time_range
        join scheduling.shift_assignment da
          on da.shift_id = d.id and da.business_id = d.business_id and da.employee_id = c.employee_id
        where c.shift_id = s.id and c.business_id = s.business_id and c.status = 'confirmed'
      )
      or (
        exists (select 1 from scheduling.shift d where d.period_id = n.id and ${draftCopy})
        and not exists (
          select 1 from scheduling.shift d
          where d.period_id = n.id and ${draftCopy}
            and not exists (select 1 from scheduling.shift_assignment da where da.shift_id = d.id and da.business_id = d.business_id)
        )
      )
    )))
)`;

/**
 * The next versions of shift `shiftId`'s period that `filledInNextDraft` reads.
 * A claim share-locks them before the shift, in the period-before-shift order
 * (`claimOpenShift`), so no draft edit, generation or publish of them runs
 * until it ends: each of those writers holds the period row while it writes.
 * An idle one too: a generation run claims it under `for update` and then
 * copies the published overrides, so it must see the claim committed.
 */
export const nextVersionsOf = (businessId: string, shiftId: SQL | string) => sql`
  select n.id from scheduling.schedule_period n
  join scheduling.shift s on s.period_id = n.previous_version_id and s.business_id = n.business_id
  where s.id = ${shiftId} and s.business_id = ${businessId} and n.status in ('idle', 'draft', 'generating')
`;

/**
 * Takes the same share lock after the shift lock, without waiting: false when
 * another transaction is writing a next version, which a claim then refuses
 * (`shift_unavailable`) rather than read a draft about to change. Never
 * waits, so it cannot invert the period-before-shift order into a deadlock;
 * a next version this transaction already holds is locked at once. Covers a
 * manager deciding a claim, and a draft made after a claim took its locks.
 */
export async function holdNextVersions(tx: Tx, businessId: string, shiftId: SQL | string): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    with held as (select p.id from scheduling.schedule_period p where p.id in (${nextVersionsOf(businessId, shiftId)}) for share skip locked)
    select (select count(*) from (${nextVersionsOf(businessId, shiftId)}) n)::int as total, (select count(*) from held)::int as held
  `);
  return rows[0].total === rows[0].held;
}

/**
 * An approved claim filled the published shift: its undecided cover requests
 * close. One past its deadline is stamped `expired`; the rest are withdrawn
 * and the people asked are told (`cover_withdrawn`), except the claimant, whose
 * own request their claim answered. Runs in the approval's transaction, under
 * the shift lock.
 */
export async function closeCoverOfClaimedShift(
  tx: Tx, businessId: string, shiftId: string, takerId: string, deciderUserId: string | null,
): Promise<void> {
  const { rows } = await tx.execute(sql`
    update scheduling.cover_request
    set status = case when expires_at <= now() then 'expired'::scheduling.cover_request_status else 'withdrawn'::scheduling.cover_request_status end,
      decided_by_user_id = case when expires_at <= now() then decided_by_user_id else ${deciderUserId}::uuid end,
      decided_at = case when expires_at <= now() then decided_at else now() end
    where business_id = ${businessId} and shift_id = ${shiftId} and status in ('pending', 'accepted')
    returning id, status, employee_id
  `);
  const told = rows.filter((row) => row.status === 'withdrawn' && String(row.employee_id) !== takerId).map((row) => String(row.id));
  await notifyCover(tx, businessId, told, 'cover_withdrawn', deciderUserId);
}

/**
 * A confirmed Ask to cover put `coverEmployeeId` on the shift in the next
 * draft: every undecided claim on the published shift is declined by the
 * confirming manager, and each claimant is told (`swap_declined`) unless it is
 * the person confirmed, whose claim this answered. Runs in the confirmation's
 * transaction, under the shift lock.
 */
export async function declineClaimsOfCoveredShift(
  tx: Tx, businessId: string, shiftId: string, coverEmployeeId: string, deciderUserId: string,
): Promise<void> {
  const { rows } = await tx.execute(sql`
    update scheduling.shift_swap_request
    set status = 'declined', decided_by_user_id = ${deciderUserId}, auto_approved = false, decided_at = now()
    where business_id = ${businessId} and shift_id = ${shiftId}
      and status in ('pending', 'accepted') and requested_by_employee_id = target_employee_id
    returning id
  `);
  for (const row of rows) {
    await notifySwapEvent(tx, businessId, String(row.id), 'swap_declined', coverEmployeeId);
  }
}
