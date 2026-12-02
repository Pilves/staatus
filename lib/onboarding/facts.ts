import { sql } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import { inLocationScope, tenantStaffAccess, type OwnerRequest } from '../auth/tenant-access';
import { employeeAccess } from '../auth/employee-access';
import { inFirstRun } from './hint';
import { tipsOff } from './tips';

/**
 * What first-run copy needs to know, read from data rather than a "seen" flag
 * (docs/design/onboarding-2026-09.md §2): each fact is the person having done
 * the thing a tip teaches. One statement per page, under the tenant context,
 * scoped to the caller's own rows (employee) or locations (manager).
 *
 * `null` means "show nothing": no access, or the read failed. First-run copy
 * only adds to a page, so it never turns a failure into an error.
 */

// Selected as epochs: Drizzle hands raw timestamps back in Postgres' text
// form, which `new Date` does not guarantee to parse (review.ts).
const epoch = (value: unknown) => (value === null ? null : new Date(Number(value) * 1000));

export type EmployeeOnboarding = {
  firstRun: boolean;
  tipsOff: boolean;
  swapRequested: boolean;
  timeEntries: number;
  openEntries: number;
  hasLeave: boolean;
  /** Web-only notifications and no Telegram chat linked. */
  telegramOffer: boolean;
};

export async function employeeOnboarding(request: OwnerRequest, now = new Date()): Promise<EmployeeOnboarding | null> {
  try {
    const access = await employeeAccess(request);
    if ('error' in access) return null;
    const { businessId, employeeId, userId } = access;
    const { rows } = await withTenantContext(businessId, (tx) => tx.execute(sql`
      select
        extract(epoch from (select max(i.accepted_at) from scheduling.employee_invitation i
          where i.business_id = ${businessId} and i.employee_id = ${employeeId})) as accepted_at,
        exists (select 1 from scheduling.shift_swap_request s
          where s.business_id = ${businessId} and s.requested_by_employee_id = ${employeeId}) as swap_requested,
        (select count(*) from attendance.time_entry e
          where e.business_id = ${businessId} and e.employee_id = ${employeeId})::int as time_entries,
        (select count(*) from attendance.time_entry e
          where e.business_id = ${businessId} and e.employee_id = ${employeeId} and e.status = 'open')::int as open_entries,
        exists (select 1 from scheduling.leave_request l
          where l.business_id = ${businessId} and l.employee_id = ${employeeId}) as has_leave,
        (select u.notification_channel = 'web' and u.telegram_chat_id is null
          from public."user" u where u.id = ${userId}) as telegram_offer
    `));
    const row = rows[0];
    const acceptedAt = epoch(row.accepted_at);
    return {
      firstRun: inFirstRun(acceptedAt, now),
      tipsOff: tipsOff(request.cookies),
      swapRequested: row.swap_requested === true,
      timeEntries: Number(row.time_entries),
      openEntries: Number(row.open_entries),
      hasLeave: row.has_leave === true,
      telegramOffer: row.telegram_offer === true,
    };
  } catch {
    return null;
  }
}

export type ManagerOnboarding = {
  firstRun: boolean;
  tipsOff: boolean;
  decided: boolean;
  publishedSincePromotion: boolean;
};

/**
 * A location manager's first run starts when they were first given a location.
 * An owner gets `null`: they reached Today through the setup checklist.
 * "Published since" counts only the manager's own locations, so a publish
 * elsewhere in the business does not retire their tips.
 */
export async function managerOnboarding(request: OwnerRequest, now = new Date()): Promise<ManagerOnboarding | null> {
  try {
    const access = await tenantStaffAccess(request);
    if ('error' in access || access.role !== 'location_manager' || access.locationIds === 'all') return null;
    const { businessId, userId, locationIds } = access;
    const { rows } = await withTenantContext(businessId, (tx) => tx.execute(sql`
      with promotion as (
        select min(created_at) as at from public.user_locations
        where business_id = ${businessId} and user_id = ${userId}
      )
      select
        extract(epoch from promotion.at) as promoted_at,
        exists (select 1 from scheduling.leave_request l
          where l.business_id = ${businessId} and l.decided_by_user_id = ${userId})
        or exists (select 1 from scheduling.shift_swap_request s
          where s.business_id = ${businessId} and s.decided_by_user_id = ${userId}) as decided,
        exists (select 1 from scheduling.schedule_period p
          where p.business_id = ${businessId}
            and p.location_id = any(${sql.param(locationIds)}::uuid[])
            and p.published_at > promotion.at) as published
      from promotion
    `));
    const row = rows[0];
    const promotedAt = epoch(row.promoted_at);
    return {
      firstRun: inFirstRun(promotedAt, now),
      tipsOff: tipsOff(request.cookies),
      decided: row.decided === true,
      publishedSincePromotion: row.published === true,
    };
  } catch {
    return null;
  }
}

/** How long after the business's first publish its success line stays. */
const FIRST_PUBLISH_MS = 10 * 60 * 1000;

/**
 * Whether this period is the business's first publish, just now: the only
 * period that has ever been published, less than ten minutes ago. Whoever
 * publishes it, owner or manager, sees the line once.
 */
export async function isFirstPublish(request: OwnerRequest, periodId: string, now = new Date()): Promise<boolean> {
  try {
    const access = await tenantStaffAccess(request);
    if ('error' in access) return false;
    const { rows } = await withTenantContext(access.businessId, (tx) => tx.execute(sql`
      select id, location_id, extract(epoch from published_at) as published_at from scheduling.schedule_period
      where business_id = ${access.businessId} and published_at is not null
      limit 2
    `));
    if (rows.length !== 1) return false;
    const [row] = rows;
    const age = now.getTime() - (epoch(row.published_at)?.getTime() ?? 0);
    return String(row.id) === periodId && inLocationScope(access, String(row.location_id))
      && age >= 0 && age < FIRST_PUBLISH_MS;
  } catch {
    return false;
  }
}
