import { moduleAvailable } from '@/lib/modules/availability';
import { z } from 'zod';
import type { ApiScope } from '@/lib/auth/api-token';
import type { OwnerRequest, TenantStaffAccess } from '@/lib/auth/tenant-access';
import { inLocationScope, tenantStaffAccess as schedulingAccess } from '@/modules/scheduling/server/access';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import { MAX_MONTHLY_HOURS } from '@/lib/people/hours-basis';
import { createEmployee, getEmployee, listEmployees, updateEmployee, type EmployeeDetail } from '@/lib/people/employees';
import { listLocations } from '@/lib/people/locations';
import { createRole, listRoles, removeRole, updateRole } from '@/lib/people/roles';
import { staffingRoleReferences } from '@/modules/scheduling/server/role-references';
import { listSchedulingRoster, listScopedEmployeeNames } from '@/lib/people/roster';
import { assignShift, createShift, removeShift, retimeShift, unassignShift, type DraftEdit } from '@/modules/scheduling/server/draft';
import { generateSchedule } from '@/modules/scheduling/server/generator/run';
import { getScheduleGrid } from '@/modules/scheduling/server/grid';
import { decideLeaveRequest, listLeaveRequests } from '@/modules/scheduling/server/leave';
import { createNextVersion, createPeriod, getPeriod, listPeriods, periodLocation } from '@/modules/scheduling/server/periods';
import { precheckShift } from '@/modules/scheduling/server/precheck-read';
import { publishPeriod } from '@/modules/scheduling/server/publish';
import { getReviewDiff } from '@/modules/scheduling/server/review';
import { getCompliance } from '@/modules/scheduling/server/compliance';
import { decideSwap, listSwapApprovals } from '@/modules/scheduling/server/swaps';
import { getDailyAttendance } from '@/modules/attendance/server/report';
import { tenantTimeZone } from '@/modules/scheduling/server/attendance-read';
import { HOUR_MS, shiftHours } from '@/modules/scheduling/rules/interval';
import { localRange, shiftLocal, wallClock } from '@/modules/scheduling/rules/zoned';
import { getProjectBoard, listProjects } from '@/modules/tasks/server/projects';
import { addComment, createTask, createTasks, getTask, setTaskCompleted, updateTask } from '@/modules/tasks/server/tasks';
import { withTenantContext } from '@/db/client';
import { DAY_MS } from '@/lib/dates';

/**
 * The operation catalog (ADR 0029): every business operation an
 * agent may reach, once, with its name, a one-sentence description a model
 * can read, the scope a token needs, and zod schemas for what goes in and
 * what comes out. The REST routes under `app/api/v1/**` are generated from
 * it (`lib/operations/routes.ts`), and MCP and the
 * assistant build on the same records — so the names below are frozen.
 *
 * A handler never reimplements a module operation: it calls the existing one
 * with the caller's request, and that operation rechecks tenant, role,
 * location scope and module entitlement exactly as it does for a screen.
 * A session caller holds every scope; a token holds the ones it was issued.
 */

export type OperationContext = {
  /** The resolved caller: `tokenId`/`scopes` set for a bearer token, absent for a session. */
  access: TenantStaffAccess;
  /** The request the module operations re-authorise from. */
  request: OwnerRequest;
};

export type Operation<Input extends z.ZodTypeAny = z.ZodTypeAny, Output extends z.ZodTypeAny = z.ZodTypeAny> = {
  /** Stable, dotted: `periods.get`. What MCP tools and the call log are named after. */
  name: string;
  /** One plain sentence. */
  description: string;
  scope: ApiScope;
  /** Reads are safe to repeat; a write is what the assistant asks the person to confirm first. */
  kind: 'read' | 'write';
  /**
   * Set only on an operation that deletes or irreversibly destroys existing
   * data, so the MCP surface can publish an honest `destructiveHint`. A write
   * is not automatically destructive: creating or editing a record is a write,
   * but only removing one destroys anything.
   */
  destructive?: true;
  input: Input;
  output: Output;
  run(ctx: OperationContext, input: z.output<Input>): Promise<z.output<Output> | { error: string }>;
};

/** Whether the caller's scopes cover one; a session (no `scopes`) covers all. */
export function hasScope(access: TenantStaffAccess, scope: ApiScope): boolean {
  return access.scopes === undefined || access.scopes.includes(scope);
}

const define = <I extends z.ZodTypeAny, O extends z.ZodTypeAny>(operation: Operation<I, O>) => operation;

// ---- shared schemas ---------------------------------------------------------

const uuid = z.string().regex(uuidPattern);
const instant = z.string();
const nullableInstant = instant.nullable();
/** `HH:mm` on the business's wall clock (`business.time_zone`), beside the UTC instant it reads. */
const localTime = z.string();
const brokenRule = z.enum(['eligibility', 'availability', 'minor', 'daily_rest', 'weekly_rest', 'night_work', 'max_hours']);
/** The shift panel's "Assign anyway" and "Retime anyway": a rule break is written only when the call names every rule it breaks. */
const acknowledge = z.array(brokenRule).max(brokenRule.options.length).optional();
const precheckResult = z.enum(['eligibility', 'availability', 'minor', 'daily_rest', 'weekly_rest', 'night_work', 'max_hours', 'overlap']);
const unfilledReasons = z.object({
  eligibility: z.number().int(), availability: z.number().int(), minor: z.number().int(),
  dailyRest: z.number().int(), weeklyRest: z.number().int(), nightWork: z.number().int(), maxHours: z.number().int(),
});
const periodStatus = z.enum(['idle', 'generating', 'draft', 'published', 'superseded']);
const decision = z.object({ decision: z.enum(['approve', 'decline']) });
const empty = z.object({});

const periodSummary = z.object({
  id: uuid, locationId: uuid, startDate: z.string(), endDate: z.string(), status: periodStatus,
  version: z.number().int(), previousVersionId: uuid.nullable(), createdAt: instant,
});
/** `date` is the local day the shift starts on, as `periods.get` places it. */
const localShiftTimes = { date: z.string(), startsLocal: localTime, endsLocal: localTime };
const draftShift = z.object({
  id: uuid, periodId: uuid, locationId: uuid, roleId: uuid, startsAt: instant, endsAt: instant, ...localShiftTimes,
  isManualOverride: z.boolean(), employeeId: uuid.nullable(),
});
/** The edit and the rules the person on it now breaks — the same list the shift panel shows. */
const draftEdit = z.object({ shift: draftShift, warnings: z.array(brokenRule) });
/**
 * A shift's start or end as the draft edits accept it: an ISO 8601 instant
 * with its offset, never a bare local time the server would have to place in
 * a zone. The same pattern as `instantValue` in `modules/scheduling/server/draft.ts`,
 * without its transform (`z.toJSONSchema`, see `roleFields`); the domain
 * re-parses and refuses an end not after the start.
 */
const instantInput = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/);
const shiftTimes = { startsAt: instantInput, endsAt: instantInput };
/** `date` is the local day the range starts on. */
const localRangeFields = { date: z.string(), startLocal: localTime, endLocal: localTime };
const diffShift = { shiftId: uuid, locationId: uuid, roleId: uuid, start: instant, end: instant, ...localRangeFields };
const leaveRequest = z.object({
  id: uuid, employeeId: uuid, type: z.enum(['holiday', 'sick', 'unpaid', 'other']),
  status: z.enum(['pending', 'approved', 'declined']), startDate: z.string(), endDate: z.string(),
  note: z.string().nullable(), decidedAt: nullableInstant, createdAt: instant,
  /** Null for a person since erased (§2.5). */
  employeeName: z.string().nullable(),
});
const swapStatus = z.enum(['pending', 'accepted', 'approved', 'declined', 'cancelled']);
const swapApproval = z.object({
  id: uuid, status: swapStatus, shiftId: uuid, kind: z.enum(['swap', 'claim']), startsAt: instant, endsAt: instant, ...localShiftTimes,
  locationName: z.string(), roleName: z.string(), fromName: z.string(), toName: z.string().nullable(),
  note: z.string().nullable(), warnings: z.array(precheckResult),
});
const attendanceShift = z.object({
  shiftId: uuid, employeeId: uuid, employeeName: z.string(), locationId: uuid, locationName: z.string(),
  start: instant, end: instant, ...localRangeFields,
});
const timeEntry = z.object({
  id: uuid, employeeId: uuid, employeeName: z.string(), locationId: uuid, locationName: z.string(),
  shiftId: uuid.nullable(), status: z.enum(['open', 'closed', 'voided']), clockedInAt: instant,
  clockedOutAt: nullableInstant, clockedInLocal: localTime, clockedOutLocal: localTime.nullable(), corrected: z.boolean(),
});
const attendanceRow = z.object({
  date: z.string(), employeeId: uuid, employeeName: z.string(), locationId: uuid, locationName: z.string(),
  shifts: z.array(attendanceShift), entries: z.array(timeEntry),
  scheduledMinutes: z.number().int(), actualMinutes: z.number().int(), varianceMinutes: z.number().int(),
  status: z.enum(['present', 'late', 'early_leave', 'absent', 'upcoming', 'unscheduled', 'in_progress']), corrected: z.boolean(),
});
/** A role as the operations publish it; an empty `locationIds` means every location, including ones added later. */
const roleSummary = z.object({ id: uuid, name: z.string(), locationIds: z.array(uuid) });
/**
 * The role input the catalog admits, matching `ownerRoleInput` minus `rate`:
 * a model can never set pay. Plain and transform-free because `z.toJSONSchema`
 * refuses transforms, and the assistant and MCP derive a tool schema from this;
 * the domain operation re-parses (trimming the name, deduping the ids).
 */
const roleFields = z.object({
  name: z.string().min(1).max(100),
  locationIds: z.array(uuid).max(500).optional(),
}).strict();
/**
 * The person as the operations publish it: a schedule-safe summary with no
 * email, phone, date of birth or calendar address, so a token holding
 * `people:write` without `people:read` receives no personal fields — `employees.list`
 * gates the email exactly this way and a write must not leak more than a read.
 */
const personSummary = z.object({ id: uuid, name: z.string(), locationIds: z.array(uuid), roleIds: z.array(uuid) });
// A week or a calendar month by the business's hours basis (ADR 0045); the domain holds a weekly business to 52.
const weeklyHours = z.union([z.number().int().min(0).max(MAX_MONTHLY_HOURS), z.null()]);
/**
 * The person input the catalog admits, mirroring `employeeInput`'s shape and
 * bounds and carrying no `.transform`: the assistant and MCP derive a tool
 * schema with `z.toJSONSchema`, which refuses a transform at tool-definition
 * time. The domain operations re-parse with the real schema, so this only has
 * to admit everything they accept. Every field of `employeeInput` is admitted —
 * there is no rate, salary or contract-weekly-hours field in it to exclude
 * (ADR 0038 keeps pay out of the catalog) — and `self` is not offered, so the
 * catalog can never reach `createEmployee`'s "This is me" path.
 *
 * Only what a new person cannot do without is required; `isMinor`
 * is among it because a wrong guess switches the minor rules off. The rest is
 * optional with no `.default`: a default would make the field required in
 * the derived tool schema, and under `.partial` it would still fill in and
 * overwrite the stored value on every `people.update`. The defaults for a new
 * person are `personDefaults`, applied in `people.create`.
 */
const personFields = z.object({
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  email: z.union([z.string().max(320), z.null()]).optional(),
  phone: z.union([z.string().max(40), z.null()]).optional(),
  isMinor: z.boolean(),
  compulsoryEducation: z.boolean().optional(),
  dateOfBirth: isoDateValue.nullable().optional(),
  minWeeklyHours: weeklyHours.optional(),
  maxWeeklyHours: weeklyHours.optional(),
  summedWorkingTime: z.boolean().optional(),
  locationIds: z.array(uuid).max(100),
  roleIds: z.array(uuid).max(100),
}).strict();
const personDefaults = {
  email: null, phone: null, compulsoryEducation: false, dateOfBirth: null,
  minWeeklyHours: null, maxWeeklyHours: null, summedWorkingTime: false,
};

/** The domain's detail record reduced to the summary the operations publish. */
const personFrom = (employee: EmployeeDetail) => ({
  id: employee.id,
  name: `${employee.firstName} ${employee.lastName}`,
  locationIds: employee.locationIds,
  roleIds: employee.roleIds,
});

/**
 * Tasks (§3d.4). Plain and transform-free like `roleFields`, because
 * the assistant and MCP derive tool schemas from them; the module operations
 * re-parse with their own schemas (trimming, lowercasing ids, the assignee rule).
 * A query string carries `true`/`false`, the other surfaces a boolean.
 */
const queryFlag = z.union([z.boolean(), z.enum(['true', 'false'])]);
const taskFields = {
  title: z.string().min(1).max(200),
  notes: z.string().max(5000).nullable().optional(),
  /** Someone placed at the project's location; anyone the caller sees for a business-wide project. */
  assigneeEmployeeId: uuid.nullable().optional(),
  dueOn: isoDateValue.nullable().optional(),
  /** `HH:mm` on the business's wall clock; only with `dueOn`. */
  dueTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
};
/** Said here, with its path, rather than left to the module's bare `invalid_input`, so a model can correct the call. */
const timeNeedsDate = (task: { dueOn?: string | null; dueTime?: string | null }) => !task.dueTime || Boolean(task.dueOn);
const timeNeedsDateIssue = { message: 'dueTime needs dueOn', path: ['dueTime'] };
const taskProject = z.object({
  id: uuid, name: z.string(),
  /** Null for a business-wide project. */
  locationId: uuid.nullable(), locationName: z.string().nullable(), archivedAt: nullableInstant,
  openCount: z.number().int(), overdueCount: z.number().int(), todayTotal: z.number().int(), todayDone: z.number().int(),
});
/** `dueOn` is a local day and `dueTime` a local `HH:mm`, as the person wrote them; nothing to convert. */
const taskSummary = z.object({
  id: uuid, projectId: uuid, sectionId: uuid, title: z.string(), notes: z.string().nullable(),
  assigneeEmployeeId: uuid.nullable(), assigneeName: z.string().nullable(), dueOn: z.string().nullable(), dueTime: z.string().nullable(),
  completedAt: nullableInstant, overdue: z.boolean(), checklistDone: z.number().int(), checklistTotal: z.number().int(),
});
/** A staff login without an employee record is named by email in the panel's feed; the catalog never publishes an email for it. */
const authorName = (name: string | null) => (name === null || name.includes('@') ? null : name);
const comment = z.object({ authorName: z.string().nullable(), body: z.string(), createdAt: instant });

const iso = (date: Date) => date.toISOString();

const isoRange = (timeZone: string) => <T extends { start: Date; end: Date }>(row: T) => ({
  ...row, start: iso(row.start), end: iso(row.end), ...localRange(row.start, row.end, timeZone),
});

/**
 * Leave requests with the person's name: without it every model tried named
 * people it made up and decided the wrong person's request. The
 * names are the pending queue's own, narrowed exactly as the requests are.
 */
async function withEmployeeNames<T extends { employeeId: string }>(ctx: OperationContext, requests: T[]) {
  const roster = await listScopedEmployeeNames(ctx.request);
  const names = new Map('employees' in roster ? roster.employees.map(({ id, name }) => [id, name]) : []);
  return requests.map((request) => ({ ...request, employeeName: names.get(request.employeeId) ?? null }));
}

/** A draft edit with its shift on the wall clock; the domain write does not read the zone, so it is read here. */
async function localDraftEdit(ctx: OperationContext, edit: Promise<DraftEdit | { error: string }>) {
  const result = await edit;
  if ('error' in result) return result;
  const timeZone = await withTenantContext(ctx.access.businessId, (tx) => tenantTimeZone(tx, ctx.access.businessId));
  return { ...result, shift: { ...result.shift, ...shiftLocal(result.shift.startsAt, result.shift.endsAt, timeZone) } };
}

// ---- the operations ---------------------------------------------------------

export const catalog = [
  define({
    name: 'locations.list',
    description: 'Lists the locations the caller may schedule, every one for an owner and the assigned ones for a location manager.',
    scope: 'schedule:read',
    kind: 'read',
    input: empty,
    output: z.object({ locations: z.array(z.object({ id: uuid, name: z.string(), accountingPeriodWeeks: z.number().int().nullable() })) }),
    async run(ctx) {
      const result = await listLocations(ctx.request);
      if ('error' in result) return result;
      return { locations: result.locations.map(({ id, name, accountingPeriodWeeks }) => ({ id, name, accountingPeriodWeeks })) };
    },
  }),
  define({
    name: 'roles.list',
    description: 'Lists the job roles of the business, which decide who can work which shift.',
    scope: 'schedule:read',
    kind: 'read',
    input: empty,
    output: z.object({ roles: z.array(roleSummary) }),
    run: (ctx) => listRoles(ctx.request),
  }),
  define({
    name: 'roles.create',
    description: 'Creates a job role, optionally limited to some locations, and refuses a name another role already uses.',
    scope: 'people:write',
    kind: 'write',
    input: roleFields,
    output: z.object({ role: roleSummary }),
    run: (ctx, input) => createRole(ctx.request, input),
  }),
  define({
    name: 'roles.update',
    description: 'Renames a job role and, when locations are given, replaces the locations it is worked at.',
    scope: 'people:write',
    kind: 'write',
    input: roleFields.extend({ roleId: uuid }),
    output: z.object({ role: roleSummary }),
    run: (ctx, { roleId, ...input }) => updateRole(ctx.request, roleId, input),
  }),
  define({
    name: 'roles.remove',
    description: 'Deletes a job role only when no person, staffing target, past or upcoming day override, shift or dated pay rate references it.',
    scope: 'people:write',
    kind: 'write',
    destructive: true,
    input: z.object({ roleId: uuid }).strict(),
    output: z.object({ ok: z.literal(true) }),
    run: (ctx, { roleId }) => removeRole(ctx.request, roleId, staffingRoleReferences),
  }),
  define({
    name: 'employees.list',
    description: 'Lists the schedulable people the caller may see with their locations and roles, and their email only when the caller holds people:read.',
    scope: 'schedule:read',
    kind: 'read',
    input: empty,
    output: z.object({
      employees: z.array(z.object({
        id: uuid, name: z.string(), locationIds: z.array(uuid), roleIds: z.array(uuid), email: z.string().nullable().optional(),
      })),
    }),
    async run(ctx) {
      const roster = await listSchedulingRoster(ctx.request);
      if ('error' in roster) return roster;
      if (!hasScope(ctx.access, 'people:read')) return roster;
      // Personal details stay owner-only (§3.6): a manager's token holding
      // `people:read` still gets the roster without emails.
      const detailed = await listEmployees(ctx.request);
      const emails = new Map('employees' in detailed ? detailed.employees.map((e) => [e.id, e.email] as const) : []);
      return { employees: roster.employees.map((person) => ({ ...person, email: emails.get(person.id) ?? null })) };
    },
  }),
  define({
    name: 'people.create',
    description: 'Creates a person record from first and last name, whether they are a minor, and their locations and roles; every other field is optional, and the person cannot sign in until someone sends an invitation from Settings.',
    scope: 'people:write',
    kind: 'write',
    input: personFields,
    output: z.object({ employee: personSummary }),
    async run(ctx, input) {
      const result = await createEmployee(ctx.request, { ...personDefaults, ...input });
      return 'error' in result ? result : { employee: personFrom(result.employee) };
    },
  }),
  define({
    name: 'people.update',
    description: 'Changes a person record as a patch: a field left out keeps its stored value, null clears an optional one, and locations or roles given replace the whole list.',
    scope: 'people:write',
    kind: 'write',
    input: personFields.partial().extend({ employeeId: uuid }),
    output: z.object({ employee: personSummary }),
    async run(ctx, { employeeId, ...input }) {
      // The domain write replaces every column, so the patch is laid over the
      // stored record here. Read and write are separate transactions, as on
      // the Settings form: a concurrent edit between them is overwritten.
      const current = await getEmployee(ctx.request, employeeId);
      if ('error' in current) return current;
      if (current.employee.erasedAt) return { error: 'erased' };
      const {
        firstName, lastName, email, phone, isMinor, compulsoryEducation, dateOfBirth,
        minWeeklyHours, maxWeeklyHours, summedWorkingTime, locationIds, roleIds,
      } = current.employee;
      const result = await updateEmployee(ctx.request, employeeId, {
        firstName, lastName, email, phone, isMinor, compulsoryEducation, dateOfBirth,
        minWeeklyHours, maxWeeklyHours, summedWorkingTime, locationIds, roleIds, ...input,
      });
      return 'error' in result ? result : { employee: personFrom(result.employee) };
    },
  }),
  define({
    name: 'periods.list',
    description: 'Lists the schedule periods of the locations the caller may see, newest first, with their location, status and version.',
    scope: 'schedule:read',
    kind: 'read',
    input: empty,
    output: z.object({ periods: z.array(periodSummary.extend({ locationName: z.string() })) }),
    async run(ctx) {
      // Named here so a reader picks the right location's period without a second lookup.
      const [periods, locations] = await Promise.all([listPeriods(ctx.request), listLocations(ctx.request)]);
      if ('error' in periods) return periods;
      if ('error' in locations) return locations;
      const names = new Map(locations.locations.map(({ id, name }) => [id, name]));
      // Both lists are narrowed by the same location scope, so every period's location is among them.
      return { periods: periods.periods.map((period) => ({ ...period, locationName: names.get(period.locationId) ?? '' })) };
    },
  }),
  define({
    name: 'periods.get',
    description: 'Returns one period with every shift, who is assigned, which shifts are open and why the last generation left them open; for one day, one person or hours worked, shifts.list is smaller.',
    scope: 'schedule:read',
    kind: 'read',
    input: z.object({ periodId: uuid }),
    output: z.object({
      period: periodSummary,
      locationName: z.string(),
      timeZone: z.string(),
      shifts: z.array(z.object({
        id: uuid, ...localShiftTimes, endsNextDay: z.boolean(), startsAt: instant, endsAt: instant, roleId: uuid, roleName: z.string(),
        employeeId: uuid.nullable(), employeeName: z.string().nullable(), isOpen: z.boolean(), isManualOverride: z.boolean(),
        reasons: z.array(z.object({ key: z.string(), count: z.number().int() })).nullable(),
      })),
      totals: z.object({ shifts: z.number().int(), open: z.number().int(), overrides: z.number().int() }),
    }),
    async run(ctx, { periodId }) {
      const period = await getPeriod(ctx.request, periodId);
      if ('error' in period) return period;
      const grid = await getScheduleGrid(ctx.request, periodId);
      if ('error' in grid) return grid;
      const shifts = grid.grid.weeks.flatMap((week) => week.days.flatMap((day) => day.shifts.map((shift) => ({
        // The grid already places each shift on the wall clock for the schedule screen.
        id: shift.id, date: shift.date, startsLocal: shift.startTime, endsLocal: shift.endTime, endsNextDay: shift.endsNextDay,
        startsAt: new Date(shift.startsAt).toISOString(), endsAt: new Date(shift.endsAt).toISOString(),
        roleId: shift.roleId, roleName: shift.roleName, employeeId: shift.employeeId, employeeName: shift.employeeName,
        isOpen: shift.isOpen, isManualOverride: shift.isManualOverride, reasons: shift.reasons,
      }))));
      return { period: period.period, locationName: grid.grid.locationName, timeZone: grid.grid.timeZone, shifts, totals: grid.grid.totals };
    },
  }),
  define({
    name: 'shifts.list',
    description: 'Lists every shift between two dates (31 days at most) at the locations the caller may see, optionally only one location, role or person, read from the published version of each period or else its draft, with the hours each person works in them already summed: use it for who works on a day, for one person\'s shifts and for how many hours someone works.',
    scope: 'schedule:read',
    kind: 'read',
    input: z.object({ from: isoDateValue, to: isoDateValue, locationId: uuid.optional(), roleId: uuid.optional(), employeeId: uuid.optional() })
      .refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) <= 30 * DAY_MS, { message: 'from must not be after to, and the range is 31 days at most' }),
    output: z.object({
      shifts: z.array(z.object({
        id: uuid, periodId: uuid, periodStatus, locationId: uuid, locationName: z.string(),
        ...localShiftTimes, endsNextDay: z.boolean(), startsAt: instant, endsAt: instant, roleId: uuid, roleName: z.string(),
        employeeId: uuid.nullable(), employeeName: z.string().nullable(), isOpen: z.boolean(),
      })),
      /** Per person, the hours of the shifts above less their planned unpaid breaks (UTC instants, so a DST night counts as worked), by name. */
      hours: z.array(z.object({ employeeId: uuid, employeeName: z.string(), hours: z.number(), shifts: z.number().int() })),
    }),
    async run(ctx, { from, to, locationId, roleId, employeeId }) {
      if (locationId !== undefined && !inLocationScope(ctx.access, locationId)) return { error: 'forbidden' };
      const listed = await listPeriods(ctx.request);
      if ('error' in listed) return listed;
      // The schedule in force is the published version; a draft opened from it
      // is a pending change, and reading both would count every shift twice.
      const published = new Set(listed.periods.filter((period) => period.status === 'published').map((period) => period.id));
      const periods = listed.periods.filter((period) => period.status !== 'superseded'
        && !(period.status !== 'published' && period.previousVersionId !== null && published.has(period.previousVersionId))
        && period.startDate <= to && period.endDate >= from && (locationId === undefined || period.locationId === locationId));
      // Each grid read rechecks tenant and location scope exactly as periods.get does.
      const grids = await Promise.all(periods.map((period) => getScheduleGrid(ctx.request, period.id)));
      const shifts = [];
      // Planned unpaid breaks, so the hours below are worked hours (ADR 0059).
      const breaks = new Map<string, number>();
      for (const [index, read] of grids.entries()) {
        if ('error' in read) return read;
        const period = periods[index];
        for (const shift of read.grid.weeks.flatMap((week) => week.days.flatMap((day) => day.shifts))) {
          if (shift.date < from || shift.date > to) continue;
          if (roleId !== undefined && shift.roleId !== roleId) continue;
          if (employeeId !== undefined && shift.employeeId !== employeeId) continue;
          breaks.set(shift.id, shift.breakMinutes ?? 0);
          shifts.push({
            id: shift.id, periodId: period.id, periodStatus: period.status, locationId: period.locationId, locationName: read.grid.locationName,
            date: shift.date, startsLocal: shift.startTime, endsLocal: shift.endTime, endsNextDay: shift.endsNextDay,
            startsAt: new Date(shift.startsAt).toISOString(), endsAt: new Date(shift.endsAt).toISOString(),
            roleId: shift.roleId, roleName: shift.roleName, employeeId: shift.employeeId, employeeName: shift.employeeName, isOpen: shift.isOpen,
          });
        }
      }
      shifts.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.locationName.localeCompare(b.locationName) || a.roleName.localeCompare(b.roleName));
      // Summed here because every model asked to add a week's shifts up got it wrong.
      const totals = new Map<string, { employeeId: string; employeeName: string; ms: number; shifts: number }>();
      for (const shift of shifts) {
        if (shift.employeeId === null) continue;
        const total = totals.get(shift.employeeId) ?? { employeeId: shift.employeeId, employeeName: shift.employeeName ?? '', ms: 0, shifts: 0 };
        total.ms += shiftHours({ ...shift, breakMinutes: breaks.get(shift.id) }) * HOUR_MS;
        total.shifts += 1;
        totals.set(shift.employeeId, total);
      }
      const hours = [...totals.values()]
        .map(({ ms, ...total }) => ({ ...total, hours: Math.round(ms / 36_000) / 100 }))
        .sort((a, b) => a.employeeName.localeCompare(b.employeeName) || a.employeeId.localeCompare(b.employeeId));
      return { shifts, hours };
    },
  }),
  define({
    name: 'periods.hours',
    description: 'Returns, for one period, each assigned person\'s hours in that period and in the accounting period the hours rule checks (the current version of every period at any location in the window, drafts included, plus this one), with the cap their maximum weekly hours set, as the compliance report counts them.',
    scope: 'schedule:read',
    kind: 'read',
    input: z.object({ periodId: uuid }),
    output: z.object({
      period: z.object({ id: uuid, locationId: uuid, locationName: z.string(), startDate: z.string(), endDate: z.string(), status: periodStatus }),
      accountingWindow: z.object({ from: z.string(), to: z.string(), weeks: z.number().int() }),
      people: z.array(z.object({
        employeeId: uuid,
        /** Null for a person since erased (§2.5). */
        employeeName: z.string().nullable(),
        periodHours: z.number(), accountingHours: z.number(), capHours: z.number().nullable(),
      })),
    }),
    async run(ctx, { periodId }) {
      const result = await getCompliance(ctx.request, periodId);
      if ('error' in result) return result;
      const { period: { id, locationId, locationName, startDate, endDate, status }, employees, report } = result.compliance;
      return {
        period: { id, locationId, locationName, startDate, endDate, status },
        accountingWindow: report.accountingWindow,
        people: report.totals
          .map(({ employeeId, periodHours, accountingHours, capHours }) => ({ employeeId, employeeName: employees[employeeId] ?? null, periodHours, accountingHours, capHours }))
          .sort((a, b) => (a.employeeName ?? '').localeCompare(b.employeeName ?? '') || a.employeeId.localeCompare(b.employeeId)),
      };
    },
  }),
  define({
    name: 'periods.create',
    description: 'Creates a period for one location and date range, filled with open shifts from that location\'s staffing targets, and refuses a range that overlaps another period there; to change a published period use periods.nextVersion instead.',
    scope: 'schedule:write',
    kind: 'write',
    input: z.object({ locationId: uuid, startDate: isoDateValue, endDate: isoDateValue }).strict(),
    output: z.object({ period: periodSummary }),
    run: (ctx, input) => createPeriod(ctx.request, input),
  }),
  define({
    name: 'periods.nextVersion',
    description: 'Opens a draft copy of one published period with its shifts and assignments, or returns the draft already open for it, where shifts can be added, moved, removed and assigned before it is published again; the published version itself is never changed.',
    scope: 'schedule:write',
    kind: 'write',
    input: z.object({ periodId: uuid }).strict(),
    output: z.object({ period: periodSummary }),
    async run(ctx, { periodId }) {
      // The "Edit published" button's call; `shiftId` is the Today page's
      // shortcut into one shift and is not offered — `periods.get` reads the copy.
      const result = await createNextVersion(ctx.request, periodId);
      return 'error' in result ? result : { period: result.period };
    },
  }),
  define({
    name: 'shifts.precheck',
    description: 'Names, for one open or filled draft shift, the first rule each eligible person would break by taking it, before anything is written.',
    scope: 'schedule:read',
    kind: 'read',
    input: z.object({ periodId: uuid, shiftId: uuid }),
    output: z.object({
      precheck: z.object({
        results: z.record(z.string(), precheckResult.nullable()),
        reasons: z.record(z.string(), z.number().int()),
      }),
    }),
    run: (ctx, { periodId, shiftId }) => precheckShift(ctx.request, periodId, shiftId),
  }),
  define({
    name: 'shifts.assign',
    description: 'Puts one employee on one draft shift, replacing whoever held it, and refuses an assignment that breaks a rule (candidate_unavailable, with the rules as warnings, nothing written) unless acknowledge names every rule it breaks, which then come back as warnings.',
    scope: 'schedule:write',
    kind: 'write',
    input: z.object({ periodId: uuid, shiftId: uuid, employeeId: uuid, acknowledge }),
    output: draftEdit,
    run: (ctx, { periodId, shiftId, employeeId, acknowledge }) => localDraftEdit(ctx, assignShift(ctx.request, periodId, shiftId, { employeeId, acknowledge })),
  }),
  define({
    name: 'shifts.unassign',
    description: 'Takes the employee off one draft shift and leaves it open as a manual override the generator will not refill.',
    scope: 'schedule:write',
    kind: 'write',
    input: z.object({ periodId: uuid, shiftId: uuid }),
    output: draftEdit,
    run: (ctx, { periodId, shiftId }) => localDraftEdit(ctx, unassignShift(ctx.request, periodId, shiftId)),
  }),
  define({
    name: 'shifts.create',
    description: 'Adds one open shift for a role, start and end to a draft period at the period\'s own location; a published period takes no new shifts until periods.nextVersion has opened its draft.',
    scope: 'schedule:write',
    kind: 'write',
    input: z.object({ periodId: uuid, roleId: uuid, ...shiftTimes }).strict(),
    output: draftEdit,
    run: (ctx, { periodId, ...input }) => localDraftEdit(ctx, createShift(ctx.request, periodId, input)),
  }),
  define({
    name: 'shifts.retime',
    description: 'Moves one shift of a draft period to a new start and end, keeping whoever holds it, and refuses a move that makes that person break a rule (candidate_unavailable, with the rules as warnings, nothing written) unless acknowledge names every rule it breaks, which then come back as warnings.',
    scope: 'schedule:write',
    kind: 'write',
    input: z.object({ periodId: uuid, shiftId: uuid, ...shiftTimes, acknowledge }).strict(),
    output: draftEdit,
    run: (ctx, { periodId, shiftId, ...input }) => localDraftEdit(ctx, retimeShift(ctx.request, periodId, shiftId, input)),
  }),
  define({
    name: 'shifts.remove',
    description: 'Deletes one shift, with whoever was assigned to it, from a draft period; a published period is changed only through the draft periods.nextVersion opens.',
    scope: 'schedule:write',
    kind: 'write',
    destructive: true,
    input: z.object({ periodId: uuid, shiftId: uuid }).strict(),
    output: z.object({ ok: z.literal(true) }),
    run: (ctx, { periodId, shiftId }) => removeShift(ctx.request, periodId, shiftId),
  }),
  define({
    name: 'periods.generate',
    description: 'Runs the generator on one period, filling its open shifts by default or rebuilding everything with mode "all", and reports what stayed unfilled and why.',
    scope: 'schedule:write',
    kind: 'write',
    input: z.object({ periodId: uuid, mode: z.enum(['fill', 'all']).default('fill') }),
    output: z.object({
      assignedCount: z.number().int(),
      unfilled: z.array(z.object({ shiftId: uuid, isManualOverride: z.boolean(), reasons: unfilledReasons })),
    }),
    async run(ctx, { periodId, mode }) {
      // The same gate the owner route keeps: the period's location must be the
      // caller's, and the module must be entitled (`modules/scheduling/server/access`).
      const access = await schedulingAccess(ctx.request);
      if ('error' in access) return access;
      const locationId = await periodLocation(access, periodId);
      if (locationId !== null && !inLocationScope(access, locationId)) return { error: 'forbidden' };
      const result = await generateSchedule({ businessId: access.businessId, periodId, mode, userId: access.userId });
      if (result.error !== null) return { error: result.error };
      return { assignedCount: result.assignments.length, unfilled: result.unfilled };
    },
  }),
  define({
    name: 'periods.review',
    description: 'Compares the draft of one period against the published schedule it would replace: unfilled, added, changed and removed shifts, and every manual override that breaks a rule.',
    scope: 'schedule:read',
    kind: 'read',
    input: z.object({ periodId: uuid }),
    output: z.object({
      review: z.object({
        periodId: uuid, startDate: z.string(), endDate: z.string(), status: z.enum(['idle', 'generating', 'draft', 'published']),
        comparedToVersion: z.number().int().nullable(), timeZone: z.string(),
        labels: z.object({ locations: z.record(z.string(), z.string()), roles: z.record(z.string(), z.string()), employees: z.record(z.string(), z.string()) }),
        diff: z.object({
          unfilled: z.array(z.object({ ...diffShift, isManualOverride: z.boolean(), previousEmployeeId: uuid.nullable(), reasons: unfilledReasons.nullable() })),
          added: z.array(z.object({ ...diffShift, employeeId: uuid })),
          changed: z.array(z.object({ ...diffShift, previousEmployeeId: uuid.nullable(), employeeId: uuid })),
          removed: z.array(z.object({ ...diffShift, employeeId: uuid.nullable() })),
        }),
        notified: z.number().int(), openBefore: z.number().int(),
        overrides: z.array(z.object({ shiftId: uuid, employeeId: uuid, start: instant, end: instant, ...localRangeFields, rules: z.array(brokenRule) })).nullable(),
        untold: z.object({ noLogin: z.number().int(), unlinked: z.number().int() }),
      }),
    }),
    async run(ctx, { periodId }) {
      const result = await getReviewDiff(ctx.request, periodId);
      if ('error' in result) return result;
      const { diff, overrides, ...review } = result.review;
      const local = isoRange(review.timeZone);
      return {
        review: {
          ...review,
          diff: {
            unfilled: diff.unfilled.map(local), added: diff.added.map(local),
            changed: diff.changed.map(local), removed: diff.removed.map(local),
          },
          overrides: overrides && overrides.map((o) => ({ ...o, ...localRange(o.start, o.end, review.timeZone) })),
        },
      };
    },
  }),
  define({
    name: 'periods.publish',
    description: 'Publishes the draft of one period, retires the version it replaces and queues the notifications and calendar sync.',
    scope: 'schedule:publish',
    kind: 'write',
    input: z.object({ periodId: uuid }),
    output: z.object({ period: z.object({ id: uuid, status: z.literal('published'), publishedAt: nullableInstant, supersededPeriodId: uuid.nullable() }) }),
    run: (ctx, { periodId }) => publishPeriod(ctx.request, periodId),
  }),
  define({
    name: 'attendance.day',
    description: 'Reports one calendar day of clocked time against the published schedule, per employee and location, included with Scheduling access.',
    scope: 'attendance:read',
    kind: 'read',
    input: z.object({ date: isoDateValue, locationId: uuid.optional() }),
    output: z.object({ rows: z.array(attendanceRow), timeZone: z.string() }),
    async run(ctx, input) {
      const result = await getDailyAttendance(ctx.request, input);
      if ('error' in result) return result;
      return {
        timeZone: result.timeZone,
        rows: result.rows.map((row) => ({
          ...row,
          shifts: row.shifts.map(isoRange(result.timeZone)),
          entries: row.entries.map((entry) => ({
            ...entry, clockedInAt: iso(entry.clockedInAt), clockedOutAt: entry.clockedOutAt ? iso(entry.clockedOutAt) : null,
            clockedInLocal: wallClock(entry.clockedInAt, result.timeZone).time,
            clockedOutLocal: entry.clockedOutAt ? wallClock(entry.clockedOutAt, result.timeZone).time : null,
          })),
        })),
      };
    },
  }),
  define({
    name: 'leave.pending',
    description: 'Lists the leave requests of the people the caller may see, undecided ones first.',
    scope: 'requests:write',
    kind: 'read',
    input: empty,
    output: z.object({ requests: z.array(leaveRequest) }),
    async run(ctx) {
      const result = await listLeaveRequests(ctx.request);
      return 'error' in result ? result : { requests: await withEmployeeNames(ctx, result.requests) };
    },
  }),
  define({
    name: 'leave.decide',
    description: 'Approves or declines one leave request; approval blocks the covered days and the employee is notified.',
    scope: 'requests:write',
    kind: 'write',
    input: decision.extend({ leaveRequestId: uuid }),
    output: z.object({ request: leaveRequest }),
    async run(ctx, { leaveRequestId, decision }) {
      const result = await decideLeaveRequest(ctx.request, leaveRequestId, { decision });
      return 'error' in result ? result : { request: (await withEmployeeNames(ctx, [result.request]))[0] };
    },
  }),
  define({
    name: 'swaps.pending',
    description: 'Lists the shift swaps and open-shift claims waiting for a manager, each with the rules the taker would break.',
    scope: 'requests:write',
    kind: 'read',
    input: empty,
    output: z.object({ requests: z.array(swapApproval), timeZone: z.string() }),
    async run(ctx) {
      const result = await listSwapApprovals(ctx.request);
      if ('error' in result) return result;
      return { ...result, requests: result.requests.map((swap) => ({ ...swap, ...shiftLocal(swap.startsAt, swap.endsAt, result.timeZone) })) };
    },
  }),
  define({
    name: 'swaps.decide',
    description: 'Approves or declines one accepted swap or claim; approval reassigns the shift and both people are notified.',
    scope: 'requests:write',
    kind: 'write',
    input: decision.extend({ swapId: uuid }),
    output: z.object({ swap: z.object({ id: uuid, status: swapStatus }) }),
    run: (ctx, { swapId, decision }) => decideSwap(ctx.request, swapId, { decision }),
  }),
  define({
    name: 'tasks.projects',
    description: 'Lists the task projects the caller may see, business-wide ones first and then by location, with their open, overdue and due-today counts, and archived ones only when includeArchived is true.',
    scope: 'tasks:read',
    kind: 'read',
    input: z.object({ includeArchived: queryFlag.optional() }).strict(),
    output: z.object({ projects: z.array(taskProject) }),
    run: (ctx, input) => listProjects(ctx.request, input),
  }),
  define({
    name: 'tasks.board',
    description: 'Returns one task project with its sections in order and the open tasks of each in order, completed ones too when showCompleted is true, with assignee names and local due dates and times.',
    scope: 'tasks:read',
    kind: 'read',
    input: z.object({ projectId: uuid, showCompleted: queryFlag.optional() }).strict(),
    output: z.object({
      project: taskProject,
      sections: z.array(z.object({ id: uuid, name: z.string(), tasks: z.array(taskSummary) })),
      /** The business's local day, against which `overdue` was read. */
      today: z.string(),
      timeZone: z.string(),
    }),
    run: (ctx, { projectId, showCompleted }) => getProjectBoard(ctx.request, projectId, { showCompleted }),
  }),
  define({
    name: 'tasks.get',
    description: 'Returns one task with its checklist and its comments, oldest first.',
    scope: 'tasks:read',
    kind: 'read',
    input: z.object({ taskId: uuid }).strict(),
    output: z.object({
      task: taskSummary,
      checklist: z.array(z.object({ text: z.string(), done: z.boolean() })),
      comments: z.array(comment),
    }),
    async run(ctx, { taskId }) {
      const result = await getTask(ctx.request, taskId);
      if ('error' in result) return result;
      return {
        task: result.task,
        checklist: result.checklist.map((item) => ({ text: item.text, done: item.doneAt !== null })),
        comments: result.events.filter((event) => event.kind === 'comment')
          .map((event) => ({ authorName: authorName(event.actorName), body: event.body ?? '', createdAt: event.createdAt })),
      };
    },
  }),
  define({
    name: 'tasks.create',
    description: 'Adds one task to the end of a section, optionally with notes, an assignee placed at the project\'s location and a due date and time; for more than one task use tasks.createMany.',
    scope: 'tasks:write',
    kind: 'write',
    input: z.object({ sectionId: uuid, ...taskFields }).strict().refine(timeNeedsDate, timeNeedsDateIssue),
    output: z.object({ task: taskSummary }),
    run: (ctx, input) => createTask(ctx.request, input),
  }),
  define({
    name: 'tasks.createMany',
    description: 'Adds up to 20 tasks to the end of one section in the order given, all or none, each with an optional assignee and due date and time: use it whenever more than one task is asked for.',
    scope: 'tasks:write',
    kind: 'write',
    input: z.object({ sectionId: uuid, tasks: z.array(z.object(taskFields).strict().refine(timeNeedsDate, timeNeedsDateIssue)).min(1).max(20) }).strict(),
    output: z.object({ tasks: z.array(taskSummary) }),
    run: (ctx, input) => createTasks(ctx.request, input),
  }),
  define({
    name: 'tasks.update',
    description: 'Changes one task as a patch: a field left out keeps its value, null clears the notes, the assignee or the due date, and a sectionId moves it to the end of that section of the same project.',
    scope: 'tasks:write',
    kind: 'write',
    input: z.object({ taskId: uuid, ...taskFields, title: taskFields.title.optional(), sectionId: uuid.optional() }).strict(),
    output: z.object({ task: taskSummary }),
    run: (ctx, { taskId, ...patch }) => updateTask(ctx.request, taskId, patch),
  }),
  define({
    name: 'tasks.complete',
    description: 'Marks one task done, recording who completed it, or reopens it when completed is false.',
    scope: 'tasks:write',
    kind: 'write',
    input: z.object({ taskId: uuid, completed: z.boolean() }).strict(),
    output: z.object({ task: taskSummary }),
    run: (ctx, { taskId, completed }) => setTaskCompleted(ctx.request, taskId, { completed }),
  }),
  define({
    name: 'tasks.comment',
    description: 'Adds a comment to the activity of one task.',
    scope: 'tasks:write',
    kind: 'write',
    input: z.object({ taskId: uuid, body: z.string().min(1).max(2000) }).strict(),
    output: z.object({ comment }),
    async run(ctx, { taskId, body }) {
      const result = await addComment(ctx.request, taskId, { body });
      if ('error' in result) return result;
      return { comment: { authorName: authorName(result.event.actorName), body: result.event.body ?? '', createdAt: result.event.createdAt } };
    },
  }),
] as const;

export type OperationName = (typeof catalog)[number]['name'];

export const operations: Readonly<Record<OperationName, Operation>> = Object.fromEntries(
  catalog.map((operation) => [operation.name, operation]),
) as Record<OperationName, Operation>;

/** Deployment availability is checked for discovery and every execution surface. */
export function operationAvailable(operation: Operation): boolean {
  return !operation.name.startsWith('tasks.') || moduleAvailable('tasks');
}
