import { createHash } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import {
  inLocationScope,
  locationScopeSql,
  tenantStaffAccess,
  type OwnerAccessError,
  type OwnerRequest,
  type TenantStaffAccess,
} from '../../../lib/auth/tenant-access';
import { isoDateValue, uuidPattern } from '../../../lib/people/input';
import { personName } from '../../../lib/people/person-name';
import { tenantTimeZone } from '../../scheduling/server/attendance-read';
import { localParts } from '../../scheduling/rules/zoned';
import type { Tx } from '../../../db/tx';
import { requireAttendanceEnabled } from './module-gate';
import { listOpenEntryEmployees, listWorkedIntervals } from './payroll-read';
import {
  DEFAULT_KITCHEN_BASIS_POINTS,
  parseKitchenBasisPoints,
  parseTotalCents,
  rangeProblem,
  splitTips,
  tipWindow,
  workedMinutes,
  type TipGroup,
  type TipShare,
} from './tip-split';

// Tip pooling (attendance spec §3b.7): one location's tips over an
// inclusive range of business-calendar dates, split between kitchen and other
// staff, and within each group by the minutes people actually clocked. Only
// closed time entries count — never the schedule — and a pool is saved as a
// snapshot of the minutes and cents it was calculated from.
//
// Access is `tenantStaffAccess`: the owner at every location, a location
// manager at the locations they hold, nobody else. The location is always
// named explicitly; one outside the manager's scope is `forbidden`, one that is
// not this tenant's `not_found`.

export type TipError =
  | OwnerAccessError
  | 'invalid_request'
  | 'attendance_disabled' | 'subscription_required'
  | 'range_reversed' | 'range_future' | 'range_too_long'
  | 'invalid_total' | 'invalid_percent'
  | 'open_entries' | 'group_without_hours' | 'preview_stale' | 'idempotency_conflict';

/** A refusal, with the names or groups the screen has to say it about. */
export type TipRefusal = { error: TipError; people?: string[]; groups?: TipGroup[] };

export type TipCandidate = { employeeId: string; name: string; minutes: number };

export type TipCandidates = {
  location: { id: string; name: string };
  from: string;
  to: string;
  timeZone: string;
  /** Everyone with clocked minutes in the window, by name. */
  people: TipCandidate[];
  /** Kitchen as ticked on the latest pool saved at this location, among `people`. */
  kitchenEmployeeIds: string[];
  /** The latest pool's kitchen share here, or the default 20 % for a location with none. */
  kitchenBasisPoints: number;
  /** Whether `kitchenBasisPoints` came from a saved pool rather than the default. */
  lastUsed: boolean;
  /** Still clocked in here with a clock-in before the window ends: a pool cannot be saved yet. */
  openEntries: string[];
};

export type TipPreview = {
  locationId: string;
  from: string;
  to: string;
  totalCents: number;
  kitchenBasisPoints: number;
  kitchenCents: number;
  staffCents: number;
  people: (TipShare & { name: string })[];
  openEntries: string[];
  fingerprint: string;
};

export type TipPoolSummary = {
  id: string;
  locationId: string;
  locationName: string;
  from: string;
  to: string;
  totalCents: number;
  kitchenBasisPoints: number;
  kitchenCents: number;
  staffCents: number;
  /** The saver's email, the only readable identity `public.user` carries; null once that login is gone. */
  savedBy: string | null;
  savedAt: string;
};

export type TipPoolDetail = TipPoolSummary & {
  allocations: { employeeId: string; name: string; group: TipGroup; minutes: number; amountCents: number }[];
};

const uuidValue = z.string().regex(uuidPattern);

const rangeInput = z.object({
  locationId: uuidValue,
  from: isoDateValue,
  to: isoDateValue,
}).strict();

const previewInput = rangeInput.extend({
  total: z.string().max(20),
  kitchenPercent: z.string().max(10),
  kitchenEmployeeIds: z.array(uuidValue).max(500),
}).strict();

const saveInput = previewInput.extend({
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  idempotencyKey: uuidValue,
}).strict();

const names = (row: Record<string, unknown>) =>
  personName({ firstName: String(row.first_name), lastName: String(row.last_name) });

/** Who may act at this one location: scope before the transaction, tenancy inside it. */
async function resolve(request: OwnerRequest, locationId: string): Promise<TenantStaffAccess | { error: TipError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!inLocationScope(access, locationId)) return { error: 'forbidden' };
  return access;
}

/**
 * The people and minutes one pool would be split over. Runs on the caller's
 * transaction after the module gate. Minutes are clipped to the window and
 * merged per person (`workedMinutes`), so an overnight entry counts only its
 * part inside the range.
 */
async function loadCandidates(
  tx: Tx,
  access: TenantStaffAccess,
  q: z.infer<typeof rangeInput>,
): Promise<Omit<TipCandidates, 'kitchenEmployeeIds' | 'kitchenBasisPoints' | 'lastUsed'> | { error: TipError }> {
  const { rows: places } = await tx.execute(sql`
    select id, name from public.location
    where id = ${q.locationId} and business_id = ${access.businessId}
  `);
  if (!places[0]) return { error: 'not_found' };

  const timeZone = await tenantTimeZone(tx, access.businessId);
  const problem = rangeProblem(q.from, q.to, localParts(new Date(), timeZone).date);
  if (problem) return { error: problem };

  const window = tipWindow(q.from, q.to, timeZone);
  const intervals = await listWorkedIntervals(tx, access.businessId, {
    from: window.start, to: window.end, locationId: q.locationId,
  });
  const minutes = workedMinutes(intervals, window);
  const open = await listOpenEntryEmployees(tx, access.businessId, { to: window.end, locationId: q.locationId });

  const ids = [...new Set([...minutes.keys(), ...open])];
  const { rows } = ids.length === 0 ? { rows: [] } : await tx.execute(sql`
    select id, first_name, last_name from public.employee
    where business_id = ${access.businessId} and id = any(${sql.param(ids)}::uuid[])
  `);
  const named = new Map(rows.map((row) => [String(row.id), names(row)]));
  const byName = (a: { name: string; employeeId: string }, b: { name: string; employeeId: string }) =>
    a.name.localeCompare(b.name) || (a.employeeId < b.employeeId ? -1 : 1);

  return {
    location: { id: String(places[0].id), name: String(places[0].name) },
    from: q.from,
    to: q.to,
    timeZone,
    people: [...minutes].map(([employeeId, worked]) => ({ employeeId, name: named.get(employeeId) ?? '', minutes: worked }))
      .sort(byName),
    openEntries: open.map((employeeId) => ({ employeeId, name: named.get(employeeId) ?? '' })).sort(byName)
      .map((person) => person.name),
  };
}

/**
 * The kitchen ticks and kitchen share of the latest pool saved at this
 * location — who is kitchen and how the pool is split rarely change between
 * pools — or nobody and the default share when none was saved yet.
 */
async function lastPool(tx: Tx, businessId: string, locationId: string): Promise<{ kitchen: Set<string>; basisPoints: number | null }> {
  const { rows: pools } = await tx.execute(sql`
    select id, kitchen_basis_points from attendance.tip_pool
    where business_id = ${businessId} and location_id = ${locationId}
    order by created_at desc, id desc limit 1
  `);
  if (!pools[0]) return { kitchen: new Set(), basisPoints: null };
  const { rows } = await tx.execute(sql`
    select employee_id from attendance.tip_allocation
    where business_id = ${businessId} and pool_id = ${String(pools[0].id)} and tip_group = 'kitchen'
  `);
  return { kitchen: new Set(rows.map((row) => String(row.employee_id))), basisPoints: Number(pools[0].kitchen_basis_points) };
}

/** People, minutes and the kitchen prefill for the form, before any amount is typed. */
export async function getTipCandidates(request: OwnerRequest, query: unknown): Promise<TipCandidates | TipRefusal> {
  const parsed = rangeInput.safeParse(query);
  if (!parsed.success) {
    const access = await tenantStaffAccess(request);
    return 'error' in access ? access : { error: 'invalid_request' };
  }
  const access = await resolve(request, parsed.data.locationId);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceEnabled();
    if (disabled) return disabled;
    const candidates = await loadCandidates(tx, access, parsed.data);
    if ('error' in candidates) return candidates;
    const last = await lastPool(tx, access.businessId, parsed.data.locationId);
    return {
      ...candidates,
      kitchenEmployeeIds: candidates.people.filter((person) => last.kitchen.has(person.employeeId)).map((person) => person.employeeId),
      kitchenBasisPoints: last.basisPoints ?? DEFAULT_KITCHEN_BASIS_POINTS,
      lastUsed: last.basisPoints !== null,
    };
  });
}

/** What a preview showed, as one digest of the inputs that decide it and every resulting row. */
function fingerprint(preview: Omit<TipPreview, 'fingerprint' | 'openEntries'>): string {
  const rows = [...preview.people]
    .sort((a, b) => (a.employeeId < b.employeeId ? -1 : 1))
    .map((share) => [share.employeeId, share.group, share.minutes, share.amountCents]);
  return createHash('sha256')
    .update(JSON.stringify([preview.locationId, preview.from, preview.to, preview.totalCents, preview.kitchenBasisPoints, rows]))
    .digest('hex');
}

/** The allocation, computed on the caller's transaction. Shared by preview and save so they cannot disagree. */
async function compute(
  tx: Tx,
  access: TenantStaffAccess,
  input: z.infer<typeof previewInput>,
): Promise<TipPreview | TipRefusal> {
  const totalCents = parseTotalCents(input.total);
  if (totalCents === null) return { error: 'invalid_total' };
  const kitchenBasisPoints = parseKitchenBasisPoints(input.kitchenPercent);
  if (kitchenBasisPoints === null) return { error: 'invalid_percent' };

  const candidates = await loadCandidates(tx, access, input);
  if ('error' in candidates) return candidates;

  // A tick for someone with no minutes here is not a member of either group.
  const kitchen = new Set(input.kitchenEmployeeIds);
  const people = candidates.people.map((person) => ({
    employeeId: person.employeeId,
    group: (kitchen.has(person.employeeId) ? 'kitchen' : 'staff') as TipGroup,
    minutes: person.minutes,
  }));
  const split = splitTips(totalCents, kitchenBasisPoints, people);
  if (!split.ok) return { error: split.error, groups: split.groups };

  const named = new Map(candidates.people.map((person) => [person.employeeId, person.name]));
  const preview = {
    locationId: input.locationId,
    from: input.from,
    to: input.to,
    totalCents,
    kitchenBasisPoints,
    kitchenCents: split.kitchenCents,
    staffCents: split.staffCents,
    people: split.shares.map((share) => ({ ...share, name: named.get(share.employeeId) ?? '' })),
  };
  return { ...preview, openEntries: candidates.openEntries, fingerprint: fingerprint(preview) };
}

/** The split as it would be saved. Writes nothing; names anyone still clocked in. */
export async function previewTipPool(request: OwnerRequest, input: unknown): Promise<{ preview: TipPreview } | TipRefusal> {
  const parsed = previewInput.safeParse(input);
  if (!parsed.success) {
    const access = await tenantStaffAccess(request);
    return 'error' in access ? access : { error: 'invalid_request' };
  }
  const access = await resolve(request, parsed.data.locationId);
  if ('error' in access) return access;

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceEnabled();
    if (disabled) return disabled;
    const preview = await compute(tx, access, parsed.data);
    return 'error' in preview ? preview : { preview };
  });
}

const summaryColumns = sql`
  p.id, p.location_id, l.name as location_name, p.period_from::text as period_from, p.period_to::text as period_to,
  p.total_cents, p.kitchen_basis_points, u.email as saved_by, extract(epoch from p.created_at) as created_at,
  coalesce((select sum(a.amount_cents) from attendance.tip_allocation a
    where a.pool_id = p.id and a.business_id = p.business_id and a.tip_group = 'kitchen'), 0)::int as kitchen_cents
`;

const summary = (row: Record<string, unknown>): TipPoolSummary => ({
  id: String(row.id),
  locationId: String(row.location_id),
  locationName: String(row.location_name),
  from: String(row.period_from),
  to: String(row.period_to),
  totalCents: Number(row.total_cents),
  kitchenBasisPoints: Number(row.kitchen_basis_points),
  kitchenCents: Number(row.kitchen_cents),
  staffCents: Number(row.total_cents) - Number(row.kitchen_cents),
  savedBy: row.saved_by === null || row.saved_by === undefined ? null : String(row.saved_by),
  savedAt: new Date(Number(row.created_at) * 1000).toISOString(),
});

async function readSummary(tx: Tx, businessId: string, where: SQL): Promise<TipPoolSummary | null> {
  const { rows } = await tx.execute(sql`
    select ${summaryColumns}
    from attendance.tip_pool p
    join public.location l on l.id = p.location_id and l.business_id = p.business_id
    left join public."user" u on u.id = p.created_by_user_id
    where p.business_id = ${businessId} and ${where}
  `);
  return rows[0] ? summary(rows[0]) : null;
}

/**
 * Saves the previewed split. Recomputed from the database inside one
 * transaction and compared with the preview's fingerprint, so what is saved is
 * exactly what was shown. A repeated idempotency key with the same fingerprint
 * answers the pool that key already saved (`replayed`), never a second one, and
 * with another fingerprint is `idempotency_conflict`; the unique constraint
 * backs that up for two requests racing each other.
 */
export async function saveTipPool(
  request: OwnerRequest,
  input: unknown,
): Promise<{ pool: TipPoolSummary; replayed: boolean } | TipRefusal> {
  const parsed = saveInput.safeParse(input);
  if (!parsed.success) {
    const access = await tenantStaffAccess(request);
    return 'error' in access ? access : { error: 'invalid_request' };
  }
  const access = await resolve(request, parsed.data.locationId);
  if ('error' in access) return access;
  const { fingerprint: shown, idempotencyKey, ...rest } = parsed.data;

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceEnabled();
    if (disabled) return disabled;

    // A key names one calculation: the same key and fingerprint is a retry and
    // answers the pool it saved; the same key with another calculation is a
    // client bug, refused rather than answered with a pool that is not this one.
    const replay = async () => {
      const { rows } = await tx.execute(sql`
        select id, location_id, fingerprint from attendance.tip_pool
        where business_id = ${access.businessId} and idempotency_key = ${idempotencyKey}
      `);
      if (!rows[0]) return null;
      if (!inLocationScope(access, String(rows[0].location_id))) return { error: 'forbidden' as const };
      if (String(rows[0].fingerprint) !== shown) return { error: 'idempotency_conflict' as const };
      const pool = await readSummary(tx, access.businessId, sql`p.id = ${String(rows[0].id)}`);
      return { pool: pool!, replayed: true };
    };
    const earlier = await replay();
    if (earlier) return earlier;

    const preview = await compute(tx, access, rest);
    if ('error' in preview) return preview;
    if (preview.openEntries.length > 0) return { error: 'open_entries' as const, people: preview.openEntries };
    if (preview.fingerprint !== shown) return { error: 'preview_stale' as const };

    const { rows } = await tx.execute(sql`
      insert into attendance.tip_pool
        (business_id, location_id, period_from, period_to, total_cents, kitchen_basis_points,
         idempotency_key, fingerprint, created_by_user_id)
      values (${access.businessId}, ${preview.locationId}, ${preview.from}, ${preview.to}, ${preview.totalCents},
        ${preview.kitchenBasisPoints}, ${idempotencyKey}, ${preview.fingerprint}, ${access.userId})
      on conflict (business_id, idempotency_key) do nothing
      returning id
    `);
    if (!rows[0]) {
      // The same key committed by a concurrent request after the read above.
      const raced = await replay();
      if (!raced) throw new Error('tip pool idempotency conflict without a pool');
      return raced;
    }
    const poolId = String(rows[0].id);
    for (const share of preview.people) {
      await tx.execute(sql`
        insert into attendance.tip_allocation (pool_id, business_id, employee_id, tip_group, worked_minutes, amount_cents)
        values (${poolId}, ${access.businessId}, ${share.employeeId}, ${share.group}::attendance.tip_group,
          ${share.minutes}, ${share.amountCents})
      `);
    }
    const saved = await readSummary(tx, access.businessId, sql`p.id = ${poolId}`);
    return { pool: saved!, replayed: false };
  });
}

/** Saved pools at the locations the caller holds, or at one of them; newest first. */
export async function listTipPools(
  request: OwnerRequest,
  query: { locationId?: string } = {},
): Promise<{ pools: TipPoolSummary[] } | TipRefusal> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (query.locationId !== undefined) {
    if (!uuidPattern.test(query.locationId)) return { error: 'invalid_request' };
    if (!inLocationScope(access, query.locationId)) return { error: 'forbidden' };
  }

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceEnabled();
    if (disabled) return disabled;
    const { rows } = await tx.execute(sql`
      select ${summaryColumns}
      from attendance.tip_pool p
      join public.location l on l.id = p.location_id and l.business_id = p.business_id
      left join public."user" u on u.id = p.created_by_user_id
      where p.business_id = ${access.businessId}
        and ${locationScopeSql(access, sql`p.location_id`)}
        ${query.locationId === undefined ? sql.empty() : sql`and p.location_id = ${query.locationId}`}
      order by p.created_at desc, p.id desc
      limit 100
    `);
    return { pools: rows.map(summary) };
  });
}

/** One saved pool with its allocation rows, as calculated when it was saved. */
export async function getTipPool(request: OwnerRequest, poolId: string): Promise<{ pool: TipPoolDetail } | TipRefusal> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(poolId)) return { error: 'not_found' };

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceEnabled();
    if (disabled) return disabled;
    const pool = await readSummary(tx, access.businessId, sql`p.id = ${poolId}`);
    if (!pool) return { error: 'not_found' as const };
    if (!inLocationScope(access, pool.locationId)) return { error: 'forbidden' as const };

    const { rows } = await tx.execute(sql`
      select a.employee_id, a.tip_group, a.worked_minutes, a.amount_cents, e.first_name, e.last_name
      from attendance.tip_allocation a
      join public.employee e on e.id = a.employee_id and e.business_id = a.business_id
      where a.pool_id = ${poolId} and a.business_id = ${access.businessId}
    `);
    const allocations = rows.map((row) => ({
      employeeId: String(row.employee_id),
      name: names(row),
      group: row.tip_group as TipGroup,
      minutes: Number(row.worked_minutes),
      amountCents: Number(row.amount_cents),
    })).sort((a, b) => (a.group === b.group ? 0 : a.group === 'kitchen' ? -1 : 1)
      || a.name.localeCompare(b.name) || (a.employeeId < b.employeeId ? -1 : 1));
    return { pool: { ...pool, allocations } };
  });
}
