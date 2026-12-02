import { z } from 'zod';
import type { AgentScope } from '@/lib/auth/agent-token';
import type { EmployeeAgentIdentity } from '@/lib/auth/employee-access';
import type { OwnerRequest } from '@/lib/auth/tenant-access';
import { isoDateValue, uuidPattern } from '@/lib/people/input';
import { clockIn, clockOut, getMyToday, type TimeEntryView } from '@/modules/attendance/server/clock';
import { correctMyEntry, createMyEntry, listMyRecentEntries } from '@/modules/attendance/server/corrections';
import { listMyNotifications, markNotificationsRead } from '@/lib/notifications/inbox';
import { notificationPreferencesSchema, reminderLeads } from '@/lib/notifications/preferences';
import { deleteAppPushToken, saveAppPushToken } from '@/lib/notifications/push';
import { readSettingsOf, saveSettingsOf } from '@/lib/notifications/settings';
import { listMyCoverRequests, respondToCover } from '@/modules/scheduling/server/cover';
import { readMyHoursWish, saveMyHoursWish } from '@/modules/scheduling/server/employee-hours';
import { listTeamCalendar, TEAM_CALENDAR_DAYS } from '@/modules/scheduling/server/team-calendar';
import { readMyWeekdays, saveMyWeekdays } from '@/modules/scheduling/server/weekday-preferences';
import { listMyShifts } from '@/modules/scheduling/server/employee-read';
import { cancelLeaveRequest, listMyLeaveRequests, submitLeaveRequest } from '@/modules/scheduling/server/leave';
import { claimOpenShift, listOpenShifts } from '@/modules/scheduling/server/open-shifts';
import { tenantTimeZone } from '@/modules/scheduling/server/attendance-read';
import { listMySwaps, listOfferTakers, proposeSwap, respondToSwap, withdrawSwap } from '@/modules/scheduling/server/swaps';
import { addMyAvailability, readMyAvailability, removeMyAvailability } from '@/modules/scheduling/server/employee-availability';
import { addMyDayOff, readMyDaysOff, removeMyDayOff } from '@/modules/scheduling/server/employee-days-off';
import { addMyComment, getMyTask, listMyTasks, setMyChecklistItemDone, setMyTaskCompleted } from '@/modules/tasks/server/my-tasks';
import { moduleAvailable } from '@/lib/modules/availability';
import { withTenantContext } from '@/db/client';
import { fromLocal, shiftLocal, wallClock } from '@/modules/scheduling/rules/zoned';

/**
 * The employee operation catalog (ADR 0069): what a person's own AI app
 * may do as them through `/api/mcp/me`. Kept apart from the staff catalog so
 * an agent token can never name a manager's operation. A handler only calls
 * the portal's own function with the caller's request, and that function
 * resolves the person through `employeeAccess` — whose bearer branch answers
 * with the grant's holder — and applies every rule it applies to a tap.
 * Outputs are parsed by their schema, which also drops what the portal
 * returns that an agent does not need (the caller's own employee id).
 */

export type EmployeeOperationContext = { access: EmployeeAgentIdentity; request: OwnerRequest };

export type EmployeeOperation<Input extends z.ZodTypeAny = z.ZodTypeAny, Output extends z.ZodTypeAny = z.ZodTypeAny> = {
  name: string;
  description: string;
  scope: AgentScope;
  kind: 'read' | 'write';
  destructive?: true;
  input: Input;
  output: Output;
  run(ctx: EmployeeOperationContext, input: z.output<Input>): Promise<z.output<Output> | { error: string }>;
};

const define = <I extends z.ZodTypeAny, O extends z.ZodTypeAny>(operation: EmployeeOperation<I, O>) => operation;

const uuid = z.string().regex(uuidPattern);
const instant = z.string();
const localTime = z.string();
const note = z.string().max(500).nullable().optional();
const empty = z.object({});

const entry = z.object({
  id: uuid, kind: z.enum(['scheduled', 'unscheduled']), status: z.enum(['open', 'closed', 'voided']),
  shiftId: uuid.nullable(), locationId: uuid, locationName: z.string(),
  scheduledStartAt: instant.nullable(), scheduledEndAt: instant.nullable(),
  clockedInAt: instant, clockedOutAt: instant.nullable(), note: z.string().nullable(),
  /** `HH:mm` on the business's wall clock, beside the instants. */
  clockedInLocal: localTime, clockedOutLocal: localTime.nullable(),
});
const shiftTimes = { startsAt: instant, endsAt: instant, date: z.string(), startsLocal: localTime, endsLocal: localTime };
const leaveRequest = z.object({
  id: uuid, type: z.enum(['holiday', 'sick', 'unpaid', 'other']), status: z.enum(['pending', 'approved', 'declined']),
  startDate: z.string(), endDate: z.string(), note: z.string().nullable(), decidedAt: instant.nullable(), createdAt: instant,
});

const swap = z.object({
  id: uuid, status: z.enum(['pending', 'accepted', 'approved', 'declined', 'cancelled']), kind: z.enum(['swap', 'claim']),
  shiftId: uuid, ...shiftTimes, locationName: z.string(), roleName: z.string(),
  fromName: z.string(), toName: z.string().nullable(), note: z.string().nullable(),
});
const swapDecision = z.object({ swap: z.object({ id: uuid, status: z.string() }) });
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const myTask = z.object({
  id: uuid, title: z.string(), notes: z.string().nullable(), projectName: z.string(), locationName: z.string().nullable(), sectionName: z.string(),
  /** A local day and a local `HH:mm`, as the manager wrote them; nothing to convert. */
  dueOn: z.string().nullable(), dueTime: z.string().nullable(),
  completedAt: instant.nullable(), overdue: z.boolean(), checklistDone: z.number().int(), checklistTotal: z.number().int(),
  /** Unassigned: a shared task of my shift today. */
  shared: z.boolean(),
});
const checklist = z.array(z.object({ id: uuid, text: z.string(), done: z.boolean() }));
const comment = z.object({ authorName: z.string().nullable(), body: z.string(), createdAt: instant });
/** A staff login without an employee record is named by email in the feed; an agent is never given it. */
const authorName = (name: string | null) => (name === null || name.includes('@') ? null : name);
const ticks = (items: { id: string; text: string; doneAt: string | null }[]) => items.map(({ id, text, doneAt }) => ({ id, text, done: doneAt !== null }));

/** One of my recent time entries, with the local day and times a correction is written in. */
const recentEntry = z.object({
  id: uuid, kind: z.enum(['scheduled', 'unscheduled']), status: z.enum(['open', 'closed', 'voided']),
  shiftId: uuid.nullable(), locationName: z.string(),
  clockedInAt: instant, clockedOutAt: instant.nullable(),
  /** `YYYY-MM-DDTHH:mm` on the business's wall clock: the form `clock.correct` and `clock.addEntry` take. */
  clockedInLocal: z.string(), clockedOutLocal: z.string().nullable(),
});
/** A wall-clock moment of the business, `YYYY-MM-DDTHH:mm`; the server turns it into an instant, so no caller converts. */
const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/);
const reason = z.string().min(1).max(500);
const stamp = (at: string, timeZone: string) => { const { date, time } = wallClock(at, timeZone); return `${date}T${time}`; };
const toInstant = (local: string, timeZone: string) =>
  fromLocal(local.slice(0, 10), Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16)), timeZone).toISOString();
const businessTimeZone = (ctx: EmployeeOperationContext) => withTenantContext(ctx.access.businessId, (tx) => tenantTimeZone(tx, ctx.access.businessId));
const localRecent = (view: { id: string; kind: 'scheduled' | 'unscheduled'; status: 'open' | 'closed' | 'voided'; shiftId: string | null; clockedInAt: string; clockedOutAt: string | null }, timeZone: string) => ({
  id: view.id, kind: view.kind, status: view.status, shiftId: view.shiftId,
  clockedInAt: view.clockedInAt, clockedOutAt: view.clockedOutAt,
  clockedInLocal: stamp(view.clockedInAt, timeZone), clockedOutLocal: view.clockedOutAt ? stamp(view.clockedOutAt, timeZone) : null,
});

const coverRequest = z.object({
  id: uuid, status: z.string(), shiftId: uuid, ...shiftTimes, locationName: z.string(), roleName: z.string(),
  /** After this the request lapses unanswered. */
  expiresAt: instant,
});

/** What an app may read of the person's notification settings; the email address stays out, as it does everywhere here. */
const notificationSettings = z.object({
  preferences: notificationPreferencesSchema,
  shiftReminderMinutes: z.union([z.literal(60), z.literal(120), z.literal(720), z.literal(1440)]).nullable(),
  telegramLinked: z.boolean(),
});
const hoursWish = z.object({ desired: z.number().nullable(), min: z.number().nullable(), max: z.number().nullable(), basis: z.enum(['week', 'month']) });
const weekdayChoices = z.array(z.object({ weekday: z.number().int().min(1).max(7), choice: z.enum(['want', 'cannot']) }));

function localEntry(view: TimeEntryView, timeZone: string) {
  return {
    ...view,
    clockedInLocal: wallClock(view.clockedInAt, timeZone).time,
    clockedOutLocal: view.clockedOutAt ? wallClock(view.clockedOutAt, timeZone).time : null,
  };
}

/** A clock write with its entry on the wall clock; the write does not read the zone, so it is read here. */
/** A list of shifts with each on the wall clock of the zone it came with. */
async function withLocalShifts<T extends { startsAt: string; endsAt: string }>(read: Promise<{ shifts: T[]; timeZone: string } | { error: string }>) {
  const list = await read;
  if ('error' in list) return list;
  return { shifts: list.shifts.map((shift) => ({ ...shift, ...shiftLocal(shift.startsAt, shift.endsAt, list.timeZone) })), timeZone: list.timeZone };
}

/** Tasks is offered only where the deployment offers the module, as on the staff server. */
export function employeeOperationAvailable(operation: { name: string }): boolean {
  return !operation.name.startsWith('tasks.') || moduleAvailable('tasks');
}

async function withLocalEntry(ctx: EmployeeOperationContext, write: Promise<{ entry: TimeEntryView } | { error: string }>) {
  const result = await write;
  if ('error' in result) return result;
  const { businessId } = ctx.access;
  const timeZone = await withTenantContext(businessId, (tx) => tenantTimeZone(tx, businessId));
  return { entry: localEntry(result.entry, timeZone), timeZone };
}

export const employeeCatalog = [
  define({
    name: 'clock.status',
    description: 'Whether I am clocked in now, today\'s shifts I can clock into (startable ones are inside their clock-in window) and the locations I may clock in at unscheduled.',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({
      open: entry.nullable(),
      shifts: z.array(z.object({
        shiftId: uuid, locationId: uuid, locationName: z.string(), roleName: z.string(), ...shiftTimes,
        startable: z.boolean(), entries: z.array(entry),
      })),
      locations: z.array(z.object({ id: uuid, name: z.string() })),
      timeZone: z.string(),
    }),
    async run(ctx) {
      const today = await getMyToday(ctx.request);
      if ('error' in today) return today;
      const { timeZone } = today;
      return {
        open: today.open ? localEntry(today.open, timeZone) : null,
        shifts: today.shifts.map(({ entries, ...shift }) => ({
          ...shift, ...shiftLocal(shift.startsAt, shift.endsAt, timeZone),
          entries: entries.map((view) => localEntry(view, timeZone)),
        })),
        locations: today.locations,
        timeZone,
      };
    },
  }),
  define({
    name: 'clock.in',
    description: 'Clock me in now. Name a startable shift from clock.status to clock into it; with no shift it is unscheduled work, and locationId is needed only when I work at several locations.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ shiftId: uuid.nullable().optional(), locationId: uuid.nullable().optional(), note }),
    output: z.object({ entry, timeZone: z.string() }),
    run: (ctx, input) => withLocalEntry(ctx, clockIn(ctx.request, {
      shiftId: input.shiftId ?? null, locationId: input.locationId ?? null, note: input.note ?? null,
    })),
  }),
  define({
    name: 'clock.out',
    description: 'Clock me out of my open entry now, with an optional note for my manager.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ note }),
    output: z.object({ entry, timeZone: z.string() }),
    run: (ctx, input) => withLocalEntry(ctx, clockOut(ctx.request, { note: input.note ?? null })),
  }),
  define({
    name: 'shifts.mine',
    description: 'My upcoming published shifts, earliest first, with local times; a shift cancelled since the last published version is listed with status cancelled.',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({
      shifts: z.array(z.object({
        id: uuid, ...shiftTimes, locationName: z.string(), roleName: z.string(),
        status: z.enum(['confirmed', 'changed', 'cancelled']), breakMinutes: z.number().int().optional(), note: z.string().nullable(),
      })),
      timeZone: z.string(),
    }),
    run: (ctx) => withLocalShifts(listMyShifts(ctx.request)),
  }),
  define({
    name: 'leave.list',
    description: 'My time-off requests, pending first, with their status.',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({ requests: z.array(leaveRequest) }),
    run: (ctx) => listMyLeaveRequests(ctx.request),
  }),
  define({
    name: 'leave.request',
    description: 'Ask my manager for whole days off from startDate to endDate (YYYY-MM-DD, inclusive, at most 366 days). Type other needs a note saying what it is.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({
      type: z.enum(['holiday', 'sick', 'unpaid', 'other']),
      startDate: isoDateValue,
      endDate: isoDateValue,
      note: z.string().max(1000).nullable().optional(),
    }),
    output: z.object({ request: leaveRequest }),
    run: (ctx, input) => submitLeaveRequest(ctx.request, { ...input, note: input.note ?? null }),
  }),
  define({
    name: 'leave.cancel',
    description: 'Withdraw one of my time-off requests, whatever its status; the request is deleted and approved days stop blocking the schedule.',
    scope: 'employee:write',
    kind: 'write',
    destructive: true,
    input: z.object({ leaveRequestId: uuid }),
    output: z.object({ request: leaveRequest }),
    run: (ctx, input) => cancelLeaveRequest(ctx.request, input.leaveRequestId),
  }),
  define({
    name: 'openShifts.list',
    description: 'Open shifts I can take: unassigned, published, not yet ended, at my locations and in my roles.',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({
      shifts: z.array(z.object({ id: uuid, ...shiftTimes, locationName: z.string(), roleName: z.string(), claimed: z.boolean() })),
      timeZone: z.string(),
    }),
    run: (ctx) => withLocalShifts(listOpenShifts(ctx.request)),
  }),
  define({
    name: 'openShifts.claim',
    description: 'Take one open shift from openShifts.list. It is assigned to me at once unless a rule refuses it; the answer names the refusal.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ shiftId: uuid }),
    output: z.object({ swap: z.object({ id: uuid, status: z.string() }) }),
    run: (ctx, input) => claimOpenShift(ctx.request, input),
  }),
  define({
    name: 'swaps.list',
    description: 'My shift swaps: offers I made (outgoing), offers waiting for my answer (incoming: made to me by name, or open ones I could take), and my shifts I can still offer, each with the colleagues it can be offered to by name.',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({
      outgoing: z.array(swap),
      incoming: z.array(swap),
      shifts: z.array(z.object({ id: uuid, ...shiftTimes, locationName: z.string(), roleName: z.string(), takers: z.array(z.object({ id: uuid, name: z.string() })) })),
      timeZone: z.string(),
    }),
    async run(ctx) {
      const swaps = await listMySwaps(ctx.request);
      if ('error' in swaps) return swaps;
      const offer = await listOfferTakers(ctx.request, swaps.shifts.map((shift) => shift.id));
      if ('error' in offer) return offer;
      const { timeZone } = swaps;
      const local = <T extends { startsAt: string; endsAt: string }>(item: T) => ({ ...item, ...shiftLocal(item.startsAt, item.endsAt, timeZone) });
      return {
        outgoing: swaps.outgoing.map(local),
        incoming: swaps.incoming.map(local),
        shifts: swaps.shifts.map((shift) => ({ ...local(shift), takers: offer.takers[shift.id] ?? [] })),
        timeZone,
      };
    },
  }),
  define({
    name: 'swaps.offer',
    description: 'Offer one of my shifts from swaps.list to a colleague: name one of its takers with targetEmployeeId, or leave it out to offer it to anyone who can take it. A manager approves before anything changes.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ shiftId: uuid, targetEmployeeId: uuid.nullable().optional(), note }),
    output: swapDecision,
    run: (ctx, input) => proposeSwap(ctx.request, { shiftId: input.shiftId, targetEmployeeId: input.targetEmployeeId ?? null, note: input.note ?? null }),
  }),
  define({
    name: 'swaps.answer',
    description: 'Accept or decline a swap offer waiting for my answer (incoming in swaps.list). Accepting sends it to a manager to approve; the shift is mine only once they do.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ swapId: uuid, decision: z.enum(['accept', 'decline']) }),
    output: swapDecision,
    run: (ctx, input) => respondToSwap(ctx.request, input.swapId, { decision: input.decision }),
  }),
  define({
    name: 'swaps.withdraw',
    description: 'Take back an offer or claim I made that no manager has decided yet (outgoing in swaps.list); nothing is reassigned.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ swapId: uuid }),
    output: swapDecision,
    run: (ctx, input) => withdrawSwap(ctx.request, input.swapId),
  }),
  define({
    name: 'availability.list',
    description: 'My availability: the weekly pattern my manager keeps, the dated entries I set myself from today to lastDay, and the dates I cannot change (approved leave or my manager\'s own entry).',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({
      timeZone: z.string(), today: z.string(), lastDay: z.string(), blockedDates: z.array(z.string()),
      entries: z.array(z.object({ id: uuid, date: z.string(), available: z.boolean(), startTime: z.string().nullable(), endTime: z.string().nullable() })),
      weekly: z.array(z.object({ weekday: z.number().int(), startTime: z.string(), endTime: z.string(), kind: z.enum(['hard', 'soft']) })),
    }),
    async run(ctx) {
      const read = await readMyAvailability(ctx.request);
      return 'error' in read ? read : read.availability;
    },
  }),
  define({
    name: 'availability.set',
    description: 'Say I am available, or not, on each date from startDate to endDate (YYYY-MM-DD, between today and lastDay of availability.list), for the whole day or between startTime and endTime (HH:mm, local). It replaces my own entry on those dates and steers the next schedule only; a date I already work a published shift is refused with that shift.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ available: z.boolean(), startDate: isoDateValue, endDate: isoDateValue, startTime: hhmm.nullable().optional(), endTime: hhmm.nullable().optional() }),
    output: z.object({ entries: z.object({ dates: z.array(z.string()) }) }),
    run: (ctx, input) => addMyAvailability(ctx.request, { ...input, startTime: input.startTime ?? null, endTime: input.endTime ?? null }),
  }),
  define({
    name: 'availability.remove',
    description: 'Delete one of my availability entries from availability.list (today or later).',
    scope: 'employee:write',
    kind: 'write',
    destructive: true,
    input: z.object({ entryId: uuid }),
    output: z.object({ entry: z.object({ id: uuid }) }),
    run: (ctx, input) => removeMyAvailability(ctx.request, input.entryId),
  }),
  define({
    name: 'daysOff.list',
    description: 'My whole days off from today to lastDay, each with who set it (me, owner or leave), and the days I work a published shift, which cannot be taken off here.',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({
      timeZone: z.string(), today: z.string(), lastDay: z.string(),
      daysOff: z.array(z.object({ date: z.string(), source: z.enum(['me', 'owner', 'leave']) })),
      shiftDays: z.array(z.object({ date: z.string(), shiftId: uuid, locationName: z.string(), roleName: z.string(), startsLocal: localTime, endsLocal: localTime })),
    }),
    async run(ctx) {
      const read = await readMyDaysOff(ctx.request);
      if ('error' in read) return read;
      const { shiftDays, ...daysOff } = read.daysOff;
      return {
        ...daysOff,
        shiftDays: shiftDays.map(({ date, shift }) => {
          const { startsLocal, endsLocal } = shiftLocal(shift.startsAt, shift.endsAt, daysOff.timeZone);
          return { date, shiftId: shift.id, locationName: shift.locationName, roleName: shift.roleName, startsLocal, endsLocal };
        }),
      };
    },
  }),
  define({
    name: 'daysOff.add',
    description: 'Mark one whole day (YYYY-MM-DD) as a day off I cannot work. No approval: it steers the next schedule. A day I already work a published shift is refused with that shift; offer it with swaps.offer instead.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ date: isoDateValue }),
    output: z.object({ dayOff: z.object({ date: z.string() }), created: z.boolean() }),
    run: (ctx, input) => addMyDayOff(ctx.request, { date: input.date }),
  }),
  define({
    name: 'daysOff.remove',
    description: 'Clear a day off I set myself (today or later); my manager\'s and leave\'s stay.',
    scope: 'employee:write',
    kind: 'write',
    destructive: true,
    input: z.object({ date: isoDateValue }),
    output: z.object({ dayOff: z.object({ date: z.string() }) }),
    run: (ctx, input) => removeMyDayOff(ctx.request, input.date),
  }),
  define({
    name: 'clock.entries',
    description: 'My time entries of the last seven days, newest first, and my ended shifts of those days that have no time record (missing). Times are local to the workplace.',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({
      entries: z.array(recentEntry),
      missing: z.array(z.object({ shiftId: uuid, locationName: z.string(), roleName: z.string(), ...shiftTimes })),
      timeZone: z.string(),
    }),
    async run(ctx) {
      const recent = await listMyRecentEntries(ctx.request);
      if ('error' in recent) return recent;
      const { timeZone } = recent;
      return {
        entries: recent.entries.map((view) => ({ ...localRecent(view, timeZone), locationName: view.locationName })),
        missing: recent.missing.map((shift) => ({
          shiftId: shift.shiftId, locationName: shift.locationName, roleName: shift.roleName,
          startsAt: shift.startsAt, endsAt: shift.endsAt, ...shiftLocal(shift.startsAt, shift.endsAt, timeZone),
        })),
        timeZone,
      };
    },
  }),
  define({
    name: 'clock.correct',
    description: 'Correct the clock-in or clock-out time of one of my entries from clock.entries, with the reason my manager will read. Times are the workplace\'s local YYYY-MM-DDTHH:mm; an open entry takes a clock-in only.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ entryId: uuid, clockedInLocal: localDateTime.optional(), clockedOutLocal: localDateTime.optional(), reason }),
    output: z.object({ entry: recentEntry.omit({ locationName: true }), timeZone: z.string() }),
    async run(ctx, input) {
      const timeZone = await businessTimeZone(ctx);
      const result = await correctMyEntry(ctx.request, input.entryId, {
        ...(input.clockedInLocal ? { clockedInAt: toInstant(input.clockedInLocal, timeZone) } : {}),
        ...(input.clockedOutLocal ? { clockedOutAt: toInstant(input.clockedOutLocal, timeZone) } : {}),
        reason: input.reason,
      });
      if ('error' in result) return result;
      return { entry: localRecent(result.entry, timeZone), timeZone };
    },
  }),
  define({
    name: 'clock.addEntry',
    description: 'Add the times I worked to one of my shifts from clock.entries\' missing list, with the reason my manager will read. Times are the workplace\'s local YYYY-MM-DDTHH:mm.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ shiftId: uuid, clockedInLocal: localDateTime, clockedOutLocal: localDateTime, reason }),
    output: z.object({ entry: recentEntry.omit({ locationName: true }), timeZone: z.string() }),
    async run(ctx, input) {
      const timeZone = await businessTimeZone(ctx);
      const result = await createMyEntry(ctx.request, {
        shiftId: input.shiftId, clockedInAt: toInstant(input.clockedInLocal, timeZone), clockedOutAt: toInstant(input.clockedOutLocal, timeZone), reason: input.reason,
      });
      if ('error' in result) return result;
      return { entry: localRecent(result.entry, timeZone), timeZone };
    },
  }),
  define({
    name: 'cover.list',
    description: 'Shifts my manager asked me to cover that still wait for my answer or for their confirmation.',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({ requests: z.array(coverRequest), timeZone: z.string() }),
    async run(ctx) {
      const list = await listMyCoverRequests(ctx.request);
      if ('error' in list) return list;
      return { requests: list.requests.map((item) => ({ ...item, ...shiftLocal(item.startsAt, item.endsAt, list.timeZone) })), timeZone: list.timeZone };
    },
  }),
  define({
    name: 'cover.answer',
    description: 'Accept or decline a request to cover a shift from cover.list. Accepting does not assign it: my manager confirms, and it is mine once the schedule is published.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ requestId: uuid, decision: z.enum(['accept', 'decline']) }),
    output: z.object({ cover: z.object({ id: uuid, status: z.string() }) }),
    run: (ctx, input) => respondToCover(ctx.request, input.requestId, { decision: input.decision }),
  }),
  define({
    name: 'notifications.list',
    description: 'My recent notifications, newest first, each with whether I have read it, and how many are unread. A manager message carries its words in text.',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({
      items: z.array(z.object({
        id: uuid, event: z.string(), locationName: z.string(), startDate: z.string(), endDate: z.string(),
        createdAt: instant, createdDate: z.string(), createdLocal: localTime, read: z.boolean(), shiftId: uuid.nullable(), text: z.string(),
      })),
      unread: z.number().int(),
      timeZone: z.string(),
    }),
    async run(ctx) {
      const inbox = await listMyNotifications(ctx.request);
      if ('error' in inbox) return inbox;
      return {
        items: inbox.items.map((item) => {
          const created = wallClock(item.createdAt, inbox.timeZone);
          return { ...item, createdDate: created.date, createdLocal: created.time };
        }),
        unread: inbox.unread,
        timeZone: inbox.timeZone,
      };
    },
  }),
  define({
    name: 'notifications.markRead',
    description: 'Mark all my notifications as read.',
    scope: 'employee:write',
    kind: 'write',
    input: empty,
    output: z.object({ read: z.number().int() }),
    run: (ctx) => markNotificationsRead(ctx.request),
  }),
  define({
    name: 'notifications.settings',
    description: 'How I am notified: for each kind of notification the channels it goes to (email, telegram, push), and how long before a shift I am reminded (minutes, or null for never).',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({ settings: notificationSettings }),
    run: (ctx) => readSettingsOf(ctx.access.userId),
  }),
  define({
    name: 'notifications.setSettings',
    description: 'Replace how I am notified: preferences names the channels for every kind from notifications.settings; shiftReminderMinutes is 60, 120, 720 or 1440, null for no reminder, or left out to keep it.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ preferences: notificationPreferencesSchema, shiftReminderMinutes: z.union([z.literal(reminderLeads[0]), z.literal(reminderLeads[1]), z.literal(reminderLeads[2]), z.literal(reminderLeads[3])]).nullable().optional() }),
    output: z.object({ settings: notificationSettings }),
    run: (ctx, input) => saveSettingsOf(ctx.access.userId, input),
  }),
  define({
    name: 'push.register',
    description: 'For the Staatus phone app only: deliver my push notifications to this phone, named by the Expo push token the app holds. A phone belongs to whoever registered it last.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ token: z.string().max(200) }),
    output: z.object({ ok: z.literal(true) }),
    run: (ctx, input) => saveAppPushToken(ctx.access, input.token),
  }),
  define({
    name: 'push.unregister',
    description: 'For the Staatus phone app only: stop delivering my push notifications to the phone with this Expo push token.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ token: z.string().max(200) }),
    output: z.object({ ok: z.literal(true) }),
    run: (ctx, input) => deleteAppPushToken(ctx.access, input.token),
  }),
  define({
    name: 'hours.get',
    description: 'How many hours I would like to work per week or month (basis says which), and the limits my manager set; null where none is set.',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({ wish: hoursWish }),
    run: (ctx) => readMyHoursWish(ctx.request),
  }),
  define({
    name: 'hours.set',
    description: 'Say how many hours I would like to work, in the basis hours.get names, within my manager\'s limits; null clears the wish. It steers the next schedule only.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ hours: z.number().int().min(1).max(744).nullable() }),
    output: z.object({ wish: hoursWish }),
    run: (ctx, input) => saveMyHoursWish(ctx.request, { hours: input.hours }),
  }),
  define({
    name: 'weekdays.get',
    description: 'The weekdays I would like to work (want) and cannot work (cannot), 1 for Monday to 7 for Sunday; a weekday not listed is neither.',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({ choices: weekdayChoices }),
    async run(ctx) {
      const read = await readMyWeekdays(ctx.request);
      return 'error' in read ? read : { choices: read.choices as z.infer<typeof weekdayChoices> };
    },
  }),
  define({
    name: 'weekdays.set',
    description: 'Replace my weekday choices: each weekday (1 Monday to 7 Sunday) at most once, as want or cannot. It steers the next schedule only; shifts lists published shifts I already work on a weekday newly marked cannot.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ choices: weekdayChoices }),
    output: z.object({ choices: weekdayChoices, shifts: z.array(z.object({ date: z.string(), startsLocal: localTime, endsLocal: localTime, locationName: z.string(), roleName: z.string() })) }),
    async run(ctx, input) {
      const saved = await saveMyWeekdays(ctx.request, input);
      if ('error' in saved && saved.error) return { error: saved.error };
      const { choices, shifts, timeZone } = saved as { choices: z.infer<typeof weekdayChoices>; shifts: Record<string, unknown>[]; timeZone: string };
      return {
        choices,
        shifts: shifts.map((row) => ({
          ...shiftLocal(new Date(String(row.starts_at)).toISOString(), new Date(String(row.ends_at)).toISOString(), timeZone),
          locationName: String(row.location), roleName: String(row.role),
        })),
      };
    },
  }),
  define({
    name: 'team.calendar',
    description: 'Who works when at my locations for four weeks from start (YYYY-MM-DD, today when left out): my own published shifts and my colleagues\', and the whole days each person is off, without the reason.',
    scope: 'employee:read',
    kind: 'read',
    input: z.object({ start: isoDateValue.optional() }),
    output: z.object({
      me: uuid, timeZone: z.string(),
      people: z.array(z.object({ id: uuid, name: z.string() })),
      shifts: z.array(z.object({ id: uuid, employeeId: uuid, ...shiftTimes, locationName: z.string(), roleName: z.string() })),
      daysOff: z.array(z.object({ employeeId: uuid, date: z.string() })),
    }),
    async run(ctx, input) {
      const team = await listTeamCalendar(ctx.request, input.start ? { start: input.start, days: TEAM_CALENDAR_DAYS } : undefined);
      if ('error' in team) return team;
      return {
        me: team.me, timeZone: team.timeZone,
        people: team.people.map((person) => ({ id: person.id, name: `${person.firstName} ${person.lastName}`.trim() })),
        shifts: team.shifts.map((shift) => ({
          id: shift.id, employeeId: shift.employeeId, startsAt: shift.startsAt, endsAt: shift.endsAt,
          ...shiftLocal(shift.startsAt, shift.endsAt, team.timeZone), locationName: shift.locationName, roleName: shift.roleName,
        })),
        daysOff: team.daysOff.map(({ employeeId, date }) => ({ employeeId, date })),
      };
    },
  }),
  define({
    name: 'tasks.mine',
    description: 'My open tasks by group (overdue, this shift, later today, upcoming, no date), the shared tasks of my shift today, and what I completed today.',
    scope: 'employee:read',
    kind: 'read',
    input: empty,
    output: z.object({
      today: z.string(), timeZone: z.string(),
      shift: z.object({ locationName: z.string(), start: z.string(), end: z.string() }).nullable(),
      groups: z.object({ overdue: z.array(myTask), this_shift: z.array(myTask), later_today: z.array(myTask), upcoming: z.array(myTask), no_date: z.array(myTask) }),
      shared: z.array(myTask),
      completedToday: z.array(myTask),
    }),
    run: (ctx) => listMyTasks(ctx.request),
  }),
  define({
    name: 'tasks.get',
    description: 'One of my tasks from tasks.mine with its checklist (item ids for tasks.tick) and its comments, oldest first.',
    scope: 'employee:read',
    kind: 'read',
    input: z.object({ taskId: uuid }),
    output: z.object({ task: myTask, checklist, comments: z.array(comment) }),
    async run(ctx, input) {
      const result = await getMyTask(ctx.request, input.taskId);
      if ('error' in result) return result;
      return {
        task: result.task,
        checklist: ticks(result.checklist),
        comments: result.events.filter((event) => event.kind === 'comment')
          .map((event) => ({ authorName: authorName(event.actorName), body: event.body ?? '', createdAt: event.createdAt })),
      };
    },
  }),
  define({
    name: 'tasks.complete',
    description: 'Mark one of my tasks done, or reopen it when completed is false.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ taskId: uuid, completed: z.boolean() }),
    output: z.object({ task: myTask }),
    run: (ctx, input) => setMyTaskCompleted(ctx.request, input.taskId, { completed: input.completed }),
  }),
  define({
    name: 'tasks.comment',
    description: 'Add a comment to one of my tasks; my manager sees it in the task\'s activity.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ taskId: uuid, body: z.string().min(1).max(2000) }),
    output: z.object({ comment }),
    async run(ctx, input) {
      const result = await addMyComment(ctx.request, input.taskId, { body: input.body });
      if ('error' in result) return result;
      return { comment: { authorName: authorName(result.event.actorName), body: result.event.body ?? '', createdAt: result.event.createdAt } };
    },
  }),
  define({
    name: 'tasks.tick',
    description: 'Tick one checklist item of my task (an id from tasks.get) as done, or untick it when done is false. Answers the whole checklist.',
    scope: 'employee:write',
    kind: 'write',
    input: z.object({ itemId: uuid, done: z.boolean() }),
    output: z.object({ checklist }),
    async run(ctx, input) {
      const result = await setMyChecklistItemDone(ctx.request, input.itemId, { done: input.done });
      return 'error' in result ? result : { checklist: ticks(result.checklist) };
    },
  }),
] as const;
