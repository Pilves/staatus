import type { Tx } from '@/db/tx';
import type { TenantStaffAccess } from './access';
import { sql } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import { resolveChannel, type ChannelPreference } from '../../../lib/notifications/channel';
import { affectedBy, diffShifts, slotKey, type DiffResult, type DiffShiftRow } from './diff';
import { inLocationScope, tenantStaffAccess } from '@/modules/scheduling/server/access';
import { AccountingWindowTooShortError, loadSnapshot } from './generator/load';
import type { WorkedInterval } from './generator/types';
import { uuidPattern } from '../../../lib/people/input';
import { personName } from '../../../lib/people/person-name';
import type { OwnerAccessError, OwnerRequest } from '@/modules/scheduling/server/access';
import { brokenRules, existingFor, type BrokenRule } from '../rules/precheck';
import { coveringHolder, versionsSinceNotified, withoutAnnounced } from './notifications/publish-notify';

/** Ids are what the diff matches on; these are what the screen prints. */
export type ReviewLabels = {
  locations: Record<string, string>;
  roles: Record<string, string>;
  employees: Record<string, string>;
};

export type PeriodReview = {
  periodId: string;
  startDate: string;
  endDate: string;
  status: 'idle' | 'generating' | 'draft' | 'published';
  /** Version of the published schedule compared against; null when none is. */
  comparedToVersion: number | null;
  /** The tenant's zone — shift instants are only readable in it (§3.4). */
  timeZone: string;
  labels: ReviewLabels;
  diff: DiffResult;
  /**
   * Distinct people publishing would notify, counted the way
   * `modules/scheduling/server/notifications/publish-notify.ts` picks them: everyone on a draft shift
   * of a first version; otherwise only whoever gains, loses or changes a shift
   * against the last version whose alerts went out (`versionsSinceNotified`,
   * so across held republishes too) (`affectedBy`), less an assignment a confirmed cover
   * already announced or a closed approval took (`withoutAnnounced`); less anyone without a login, who has
   * nowhere to be told.
   */
  notified: number;
  /** Unfilled draft shifts that were already open in the published version, so no change. */
  openBefore: number;
  /** Open draft positions that are newly created or newly emptied. */
  opened?: string[];
  /**
   * Manual overrides in the draft whose person breaks a rule, with the rules —
   * the write's own checks (`rules/precheck.ts`), so publish can say what it
   * would put out. Empty outside a draft; null when the rules could
   * not be checked (the location's accounting window is misconfigured).
   */
  overrides: { shiftId: string; employeeId: string; start: string; end: string; rules: BrokenRule[] }[] | null;
  /**
   * People publishing affects but cannot reach: `noLogin` have no account, so
   * nothing is written for them; `unlinked` chose Telegram without linking it,
   * so only the bell inside Staatus has it (`resolveChannel`'s `pending_link`).
   */
  untold: { noLogin: number; unlinked: number };
};

type ReviewError = OwnerAccessError | 'invalid_id';

/**
 * The draft of one period against the published schedule it would replace
 * (§3.1 step 3).
 *
 * "Current published" is the highest-versioned published period for the same
 * location and the same dates — the one §3.1 step 2 made this draft a parallel
 * version of. There may be none, and then every assignment is new.
 *
 * `businessId` comes from `ownerAccess`, never from the URL, and every
 * statement runs inside `withTenantContext` so RLS scopes the read to it.
 */
export async function getReviewDiff(
  request: OwnerRequest,
  periodId: string,
): Promise<{ review: PeriodReview } | { error: ReviewError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(periodId)) return { error: 'invalid_id' };
  return withTenantContext(access.businessId, tx => reviewPeriodInTransaction(tx, access, periodId));
}

/** Changed assigned shifts include additions, retimes and reassigned positions. */
export function changedOverrideIds(diff: DiffResult): Set<string> {
  return new Set([...diff.added, ...diff.changed].map(shift => shift.shiftId));
}

export function filterReviewOverrides(overrides: NonNullable<PeriodReview['overrides']>, diff: DiffResult) {
  const changed = changedOverrideIds(diff);
  return overrides.filter(warning => changed.has(warning.shiftId));
}

/** Internal composition seam, also used by the locked calendar review. */
export async function reviewPeriodInTransaction(tx: Tx, access: TenantStaffAccess, periodId: string, collectUntold?: (people: { noLogin: string[]; unlinked: string[] }) => void, collectWarnings?: (warnings: PeriodReview['overrides']) => void): Promise<{ review: PeriodReview } | { error: ReviewError }> {
  const { businessId } = access;
    const meta = await tx.execute(sql`
      select
        to_char(p.start_date, 'YYYY-MM-DD') as start_date,
        to_char(p.end_date, 'YYYY-MM-DD') as end_date,
        p.status,
        p.location_id,
        p.previous_version_id,
        b.time_zone,
        pub.id as published_id,
        pub.version as published_version
      from scheduling.schedule_period p
      join public.business b on b.id = p.business_id
      left join lateral (
        select v.id, v.version
        from scheduling.schedule_period v
        where v.business_id = ${businessId}
          and v.location_id = p.location_id
          and v.start_date = p.start_date
          and v.end_date = p.end_date
          and v.status = 'published'
          and v.id <> p.id
        order by v.version desc
        limit 1
      ) pub on true
      where p.id = ${periodId} and p.business_id = ${businessId}
    `);
    if (meta.rows.length === 0) return { error: 'not_found' as ReviewError };
    const row = meta.rows[0];
    if (!inLocationScope(access, String(row.location_id))) return { error: 'forbidden' as ReviewError };
    const publishedId = row.published_id === null ? null : String(row.published_id);
    // The count of people told diffs against the version the sender will: the
    // last one whose alerts went out, past any held since (§3.7). The list the
    // screen prints stays against the current published version (§3.1 step 3).
    const chain = await versionsSinceNotified(
      tx, businessId, row.previous_version_id === null ? null : String(row.previous_version_id),
    );
    const baselineId = chain.find(version => version.notified)?.id ?? null;

    // Both sides in one pass: they differ only by `period_id`, and the labels
    // the screen prints come along rather than in three more authorised reads.
    // `unfilled_shift` joins only where the shift has no assignment — a filled
    // shift is filled whatever an earlier run left behind (ADR 0010).
    const shifts = await tx.execute(sql`
      select
        s.period_id,
        s.id,
        s.location_id,
        s.role_id,
        extract(epoch from lower(s.time_range)) as starts_at,
        extract(epoch from upper(s.time_range)) as ends_at,
        s.is_manual_override,
        s.break_minutes,
        s.note,
        ${coveringHolder} as employee_id,
        l.name as location_name,
        r.name as role_name,
        e.first_name,
        e.last_name,
        e.user_id is not null as has_login,
        usr.notification_channel,
        usr.telegram_chat_id,
        u.eligibility,
        u.availability,
        u.minor,
        u.daily_rest,
        u.weekly_rest,
        u.night_work,
        u.max_hours
      from scheduling.shift s
      join public.location l on l.id = s.location_id and l.business_id = s.business_id
      join public.role r on r.id = s.role_id and r.business_id = s.business_id
      left join scheduling.shift_assignment a
        on a.shift_id = s.id and a.business_id = s.business_id
      left join public.employee e
        on e.id = a.employee_id and e.business_id = s.business_id
      left join public."user" usr on usr.id = e.user_id
      left join scheduling.unfilled_shift u
        on u.shift_id = s.id and u.business_id = s.business_id and a.employee_id is null
      where s.business_id = ${businessId}
        and s.period_id in (${periodId}, ${publishedId ?? periodId}, ${baselineId ?? periodId})
      order by lower(s.time_range), s.id
    `);

    const labels: ReviewLabels = { locations: {}, roles: {}, employees: {} };
    const draft: DiffShiftRow[] = [];
    const published: DiffShiftRow[] = [];
    const baseline: DiffShiftRow[] = [];
    const withLogin = new Set<string>();
    const unlinked = new Set<string>();

    for (const r of shifts.rows) {
      // An erased holder of a shift that has not started reads as open (`coveringHolder`).
      const employeeId = r.employee_id === null ? null : String(r.employee_id);
      if (employeeId && r.has_login === true) withLogin.add(employeeId);
      if (employeeId && r.has_login === true && resolveChannel({
        notificationChannel: r.notification_channel as ChannelPreference,
        telegramChatId: r.telegram_chat_id === null ? null : Number(r.telegram_chat_id),
      }).kind === 'pending_link') unlinked.add(employeeId);
      labels.locations[String(r.location_id)] = String(r.location_name);
      labels.roles[String(r.role_id)] = String(r.role_name);
      if (employeeId) labels.employees[employeeId] = personName({ firstName: String(r.first_name), lastName: String(r.last_name) });

      const shift: DiffShiftRow = {
        shiftId: String(r.id),
        locationId: String(r.location_id),
        roleId: String(r.role_id),
        // Selected as epochs: Drizzle hands raw timestamps back in Postgres'
        // text form, which `new Date` does not guarantee to parse (load.ts).
        start: new Date(Number(r.starts_at) * 1000),
        end: new Date(Number(r.ends_at) * 1000),
        breakMinutes: Number(r.break_minutes),
        employeeId,
        isManualOverride: Boolean(r.is_manual_override),
        note: r.note === null ? null : String(r.note),
      };

      if (String(r.period_id) === periodId) {
        draft.push({
          ...shift,
          reasons: r.eligibility === null ? null : {
            eligibility: Number(r.eligibility),
            availability: Number(r.availability),
            minor: Number(r.minor),
            dailyRest: Number(r.daily_rest),
            weeklyRest: Number(r.weekly_rest),
            nightWork: Number(r.night_work),
            maxHours: Number(r.max_hours),
          },
        });
      } else {
        if (String(r.period_id) === publishedId) published.push(shift);
        if (String(r.period_id) === baselineId) baseline.push(shift);
      }
    }

    const diff = diffShifts(draft, published);
    // A confirmed cover's person, or a closed approval's taker, is not told
    // again, exactly as the sender rules; with no version told yet, everyone
    // on the draft is told it exists. The count diffs against the sender's
    // baseline, so across held republishes it names exactly who the merged
    // alert tells (§3.7); the list above stays against the published version.
    const told = baselineId
      ? affectedBy(await withoutAnnounced(tx, businessId, {
        periodId, replacedId: String(row.previous_version_id), periodIds: chain.map((version) => version.id),
      }, baselineId === publishedId ? diff : diffShifts(draft, baseline)))
      : new Set(draft.flatMap((s) => (s.employeeId ? [s.employeeId] : [])));
    // The diff pairs an open draft shift with an open published one in the same
    // slot before anything else, so an open shift with no previous holder was
    // open before exactly when its slot had a spare open published shift.
    const spareOpen = new Map<string, number>();
    const slot = (s: DiffShiftRow | DiffResult['unfilled'][number]) => slotKey(s);
    for (const s of published) if (!s.employeeId) spareOpen.set(slot(s), (spareOpen.get(slot(s)) ?? 0) + 1);
    let openBefore = 0;
    const opened: string[] = [];
    for (const s of diff.unfilled) {
      const spare = spareOpen.get(slot(s)) ?? 0;
      if (s.previousEmployeeId === null && spare > 0) {
        spareOpen.set(slot(s), spare - 1);
        openBefore += 1;
      } else opened.push(s.shiftId);
    }

    let overrides: PeriodReview['overrides'] = [];
    if (row.status === 'draft' && draft.some((s) => s.isManualOverride && s.employeeId)) {
      try {
        const snapshot = await loadSnapshot(tx, businessId, periodId);
        const assigned: WorkedInterval[] = draft.flatMap((s) => (s.employeeId
          ? [{ employeeId: s.employeeId, shiftId: s.shiftId, start: s.start, end: s.end, breakMinutes: s.breakMinutes }]
          : []));
        for (const s of draft) {
          const person = s.isManualOverride && s.employeeId
            ? snapshot.employees.find((e) => e.id === s.employeeId)
            : undefined;
          if (!person) continue;
          const rules = brokenRules(
            person,
            { locationId: s.locationId, roleId: s.roleId, interval: { start: s.start, end: s.end, breakMinutes: s.breakMinutes } },
            existingFor(snapshot.worked, assigned, person.id, s.shiftId),
            snapshot,
          );
          if (rules.length > 0) {
            overrides.push({ shiftId: s.shiftId, employeeId: person.id, start: s.start.toISOString(), end: s.end.toISOString(), rules });
          }
        }
      } catch (error) {
        if (!(error instanceof AccountingWindowTooShortError)) throw error;
        overrides = null;
      }
    }
    // The review only names changes, but the calendar publisher still checks
    // every override as before, including carried-over assignments.
    collectWarnings?.(overrides);
    if (overrides !== null) overrides = filterReviewOverrides(overrides, diff);
    const affected = [...told];
    const unreachable = {
      noLogin: affected.filter(employeeId => !withLogin.has(employeeId)),
      unlinked: affected.filter(employeeId => unlinked.has(employeeId)),
    };
    collectUntold?.(unreachable);

    return {
      review: {
        periodId,
        startDate: String(row.start_date),
        endDate: String(row.end_date),
        status: String(row.status) as PeriodReview['status'],
        comparedToVersion: row.published_version === null ? null : Number(row.published_version),
        timeZone: String(row.time_zone),
        labels,
        diff,
        notified: affected.filter((employeeId) => withLogin.has(employeeId)).length,
        openBefore,
        opened,
        overrides,
        untold: {
          noLogin: unreachable.noLogin.length,
          unlinked: unreachable.unlinked.length,
        },
      },
    };
}
