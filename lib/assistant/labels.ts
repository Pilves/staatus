import { sql } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { inLocationScope, type TenantStaffAccess } from '@/lib/auth/tenant-access';
import { dayFormat as calendarDayFormat, formatDateRange, timeFormat } from '@/lib/i18n/dates';
import { personName } from '@/lib/people/person-name';

/** Field name → what the person reads in the proposal card instead of the id. */
export type ProposalLabels = Record<string, string>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uuidField = (input: Record<string, unknown>, field: string): string | null => {
  const value = input[field];
  return typeof value === 'string' && UUID.test(value) ? value : null;
};

const uuidArrayField = (input: Record<string, unknown>, field: string): string[] => {
  const value = input[field];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && UUID.test(item)) : [];
};

/**
 * The names behind the ids a write proposal carries: a person
 * confirming "Assign a shift" reads "Jaan Kask" and "Barista · Wed 10 Jun
 * 08:00–16:00 · Kalamaja", not two uuids. Read under the caller's tenant and
 * narrowed to the locations they hold, so a model that names an id outside
 * the person's scope gets no label for it — the confirm route refuses the
 * write itself. Anything unresolved is simply absent, and the card shows the
 * placeholder instead of the raw id.
 */
export async function proposalLabels(
  access: TenantStaffAccess,
  input: Record<string, unknown>,
  facts: { locale: string; timeZone: string },
): Promise<ProposalLabels> {
  const employeeId = uuidField(input, 'employeeId');
  const shiftId = uuidField(input, 'shiftId');
  const periodId = uuidField(input, 'periodId');
  const leaveRequestId = uuidField(input, 'leaveRequestId');
  const swapId = uuidField(input, 'swapId');
  const roleId = uuidField(input, 'roleId');
  const locationId = uuidField(input, 'locationId');
  const locationIds = uuidArrayField(input, 'locationIds');
  const roleIds = uuidArrayField(input, 'roleIds');
  const sectionId = uuidField(input, 'sectionId');
  const taskId = uuidField(input, 'taskId');
  const assigneeId = uuidField(input, 'assigneeEmployeeId');
  const drafts = taskDrafts(input);
  const assigneeIds = [...new Set([assigneeId, ...drafts.map((draft) => draft.assigneeEmployeeId)])]
    .filter((id): id is string => id !== null);
  if (!employeeId && !shiftId && !periodId && !leaveRequestId && !swapId && !roleId && !locationId && locationIds.length === 0 && roleIds.length === 0
    && !sectionId && !taskId && drafts.length === 0 && assigneeIds.length === 0) return {};

  const businessId = access.businessId;
  const scoped = (locationId: string) => inLocationScope(access, locationId);
  const managerOnly = access.locationIds === 'all' ? sql`true`
    : sql`exists (select 1 from public.employee_location el where el.employee_id = e.id and el.business_id = e.business_id and el.location_id = any(${sql.param(access.locationIds)}::uuid[]))`;
  const time = timeFormat(facts.locale, facts.timeZone);
  // English reads day-first like the rest of the product (`lib/i18n/dates.ts`): en-GB order, "Sept" trimmed to "Sep".
  const dayFormat = new Intl.DateTimeFormat(facts.locale === 'en' ? 'en-GB' : facts.locale, { timeZone: facts.timeZone, weekday: 'short', day: 'numeric', month: 'short' });
  const day = { format: (date: Date) => dayFormat.format(date).replace(/\bSept\b/g, 'Sep') };
  const person = (row: Record<string, unknown>) => personName({ firstName: String(row.first_name), lastName: String(row.last_name) }, facts.locale);

  const labels: ProposalLabels = {};
  await withTenantContext(businessId, async (tx) => {
    if (employeeId) {
      const rows = await tx.execute(sql`
        select e.first_name, e.last_name from public.employee e
        where e.id = ${employeeId} and e.business_id = ${businessId} and ${managerOnly}
      `);
      const row = rows.rows[0];
      if (row) labels.employeeId = person(row);
    }
    if (shiftId) {
      const rows = await tx.execute(sql`
        select s.location_id, l.name as location_name, r.name as role_name,
          extract(epoch from lower(s.time_range)) as starts_at, extract(epoch from upper(s.time_range)) as ends_at,
          e.first_name, e.last_name
        from scheduling.shift s
        join public.location l on l.id = s.location_id and l.business_id = s.business_id
        join public.role r on r.id = s.role_id and r.business_id = s.business_id
        left join scheduling.shift_assignment a on a.shift_id = s.id and a.business_id = s.business_id
        left join public.employee e on e.id = a.employee_id and e.business_id = a.business_id
        where s.id = ${shiftId} and s.business_id = ${businessId}
      `);
      const row = rows.rows[0];
      if (row && scoped(String(row.location_id))) {
        const starts = new Date(Number(row.starts_at) * 1000);
        const ends = new Date(Number(row.ends_at) * 1000);
        const parts = [String(row.role_name), `${day.format(starts)} ${time.format(starts)}–${time.format(ends)}`, String(row.location_name)];
        if (row.first_name) parts.push(person(row));
        labels.shiftId = parts.join(' · ');
      }
    }
    if (periodId) {
      const rows = await tx.execute(sql`
        select p.location_id, l.name as location_name, p.start_date::text as start_date, p.end_date::text as end_date
        from scheduling.schedule_period p
        join public.location l on l.id = p.location_id and l.business_id = p.business_id
        where p.id = ${periodId} and p.business_id = ${businessId}
      `);
      const row = rows.rows[0];
      if (row && scoped(String(row.location_id))) {
        labels.periodId = `${String(row.location_name)} · ${formatDateRange(facts.locale, String(row.start_date), String(row.end_date))}`;
      }
    }
    if (leaveRequestId) {
      const rows = await tx.execute(sql`
        select e.first_name, e.last_name, lr.start_date::text as start_date, lr.end_date::text as end_date
        from scheduling.leave_request lr
        join public.employee e on e.id = lr.employee_id and e.business_id = lr.business_id
        where lr.id = ${leaveRequestId} and lr.business_id = ${businessId} and ${managerOnly}
      `);
      const row = rows.rows[0];
      if (row) labels.leaveRequestId = `${person(row)} · ${formatDateRange(facts.locale, String(row.start_date), String(row.end_date))}`;
    }
    if (swapId) {
      const rows = await tx.execute(sql`
        select s.location_id, l.name as location_name, r.name as role_name,
          extract(epoch from lower(s.time_range)) as starts_at, extract(epoch from upper(s.time_range)) as ends_at,
          e.first_name, e.last_name
        from scheduling.shift_swap_request w
        join scheduling.shift s on s.id = w.shift_id and s.business_id = w.business_id
        join public.location l on l.id = s.location_id and l.business_id = s.business_id
        join public.role r on r.id = s.role_id and r.business_id = s.business_id
        join public.employee e on e.id = w.requested_by_employee_id and e.business_id = w.business_id
        where w.id = ${swapId} and w.business_id = ${businessId}
      `);
      const row = rows.rows[0];
      if (row && scoped(String(row.location_id))) {
        const starts = new Date(Number(row.starts_at) * 1000);
        const ends = new Date(Number(row.ends_at) * 1000);
        labels.swapId = [String(row.role_name), `${day.format(starts)} ${time.format(starts)}–${time.format(ends)}`, String(row.location_name), person(row)].join(' · ');
      }
    }
    if (roleId) {
      const rows = await tx.execute(sql`select name from public.role where id = ${roleId} and business_id = ${businessId}`);
      const row = rows.rows[0];
      if (row) labels.roleId = String(row.name);
    }
    if (locationId) {
      // Named only for a location the caller holds, as `locationIds` below is.
      const rows = await tx.execute(sql`select name from public.location where id = ${locationId} and business_id = ${businessId}`);
      const row = rows.rows[0];
      if (row && scoped(locationId)) labels.locationId = String(row.name);
    }
    if (locationIds.length > 0) {
      // Roles are business-wide, but a location label is only named for one the
      // caller holds, exactly as a shift's place is.
      const unique = [...new Set(locationIds)];
      const rows = await tx.execute(sql`
        select id, name from public.location where business_id = ${businessId} and id = any(${sql.param(unique)}::uuid[])
      `);
      const nameById = new Map(rows.rows.filter((row) => scoped(String(row.id))).map((row) => [String(row.id), String(row.name)]));
      const names = unique.map((id) => nameById.get(id)).filter((name): name is string => name !== undefined);
      if (names.length > 0) labels.locationIds = names.join(', ');
    }
    if (roleIds.length > 0) {
      // Roles are business-wide, so any staff may see a role's name (the same
      // reason the single `roleId` resolves for a manager); only the tenant
      // narrows the lookup, never a location.
      const unique = [...new Set(roleIds)];
      const rows = await tx.execute(sql`
        select id, name from public.role where business_id = ${businessId} and id = any(${sql.param(unique)}::uuid[])
      `);
      const nameById = new Map(rows.rows.map((row) => [String(row.id), String(row.name)]));
      const names = unique.map((id) => nameById.get(id)).filter((name): name is string => name !== undefined);
      if (names.length > 0) labels.roleIds = names.join(', ');
    }
    // Tasks: a project is named only when it is business-wide or at a
    // location the caller holds, as the Tasks operations decide who sees it.
    const projectInScope = (row: Record<string, unknown>) => row.location_id === null || scoped(String(row.location_id));
    if (sectionId) {
      const rows = await tx.execute(sql`
        select p.location_id, p.name as project_name, s.name as section_name
        from tasks.section s join tasks.project p on p.id = s.project_id and p.business_id = s.business_id
        where s.id = ${sectionId} and s.business_id = ${businessId}
      `);
      const row = rows.rows[0];
      if (row && projectInScope(row)) labels.sectionId = `${String(row.project_name)} · ${String(row.section_name)}`;
    }
    if (taskId) {
      const rows = await tx.execute(sql`
        select p.location_id, p.name as project_name, t.title
        from tasks.task t join tasks.project p on p.id = t.project_id and p.business_id = t.business_id
        where t.id = ${taskId} and t.business_id = ${businessId}
      `);
      const row = rows.rows[0];
      if (row && projectInScope(row)) labels.taskId = `${String(row.title)} · ${String(row.project_name)}`;
    }
    const assignees = new Map<string, string>();
    if (assigneeIds.length > 0) {
      const rows = await tx.execute(sql`
        select e.id, e.first_name, e.last_name from public.employee e
        where e.business_id = ${businessId} and e.id = any(${sql.param(assigneeIds)}::uuid[]) and ${managerOnly}
      `);
      for (const row of rows.rows) assignees.set(String(row.id), person(row));
    }
    if (assigneeId && assignees.has(assigneeId)) labels.assigneeEmployeeId = assignees.get(assigneeId)!;
    // One line per task: its title, who it is for and when it is due. A person
    // the caller cannot see leaves the whole list unlabelled, so the card falls
    // back to the redacted input rather than hiding that someone is assigned.
    if (drafts.length > 0 && drafts.every((draft) => draft.assigneeEmployeeId === null || assignees.has(draft.assigneeEmployeeId))) {
      const dueDay = calendarDayFormat(facts.locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
      const lines = drafts.map((draft) => [
        draft.title,
        ...(draft.assigneeEmployeeId ? [assignees.get(draft.assigneeEmployeeId)!] : []),
        ...(draft.dueOn ? [`${dueDay.format(new Date(`${draft.dueOn}T00:00:00Z`))}${draft.dueTime ? ` ${draft.dueTime}` : ''}`] : []),
      ].join(' · '));
      labels.tasks = lines.join('\n');
      drafts.forEach((draft, index) => { if (draft.hasNotes) labels[`taskNote.${index}`] = lines[index]; });
    }
  });
  return labels;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const HH_MM = /^\d{2}:\d{2}$/;

/**
 * The tasks of a `tasks.createMany` proposal, as far as a card can name them.
 * One task without a title leaves the whole list unlabelled, so the card never
 * lists fewer tasks than the call it confirms.
 */
function taskDrafts(input: Record<string, unknown>) {
  const list = input.tasks;
  const titled = (item: unknown): item is Record<string, unknown> =>
    typeof item === 'object' && item !== null && typeof (item as { title?: unknown }).title === 'string';
  if (!Array.isArray(list) || !list.every(titled)) return [];
  return list.map((draft) => {
    const dueOn = typeof draft.dueOn === 'string' && ISO_DAY.test(draft.dueOn) ? draft.dueOn : null;
    return {
      title: String(draft.title),
      hasNotes: typeof draft.notes === 'string' && Boolean(draft.notes.trim()),
      assigneeEmployeeId: uuidField(draft, 'assigneeEmployeeId'),
      dueOn,
      dueTime: dueOn && typeof draft.dueTime === 'string' && HH_MM.test(draft.dueTime) ? draft.dueTime : null,
    };
  });
}
