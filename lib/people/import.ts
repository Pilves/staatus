import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../db/client';
import { business, employee, employeeLocation, employeeRole, location, role } from '../../db/schema/index';
import { enqueueNewLocationCalendar } from '../jobs/calendar-access';
import { startPaidHoursSource } from '../owner/paid-hours-source';
import { type OwnerAccessError, type OwnerRequest } from '../auth/owner-access';
import { employeeScope, inLocationScope, locationScope, tenantStaffAccess, type TenantStaffAccess } from '../auth/tenant-access';
import { issueEmployeeInvitation } from './employee-invitations';
import { insertEmployee, writeEmployeeUpdate } from './employees';
import { birthDateProblem, employeeInput, IMPORT_MAX_CHARS, IMPORT_MAX_ROWS, locationInput, roleInput, type EmployeeInput } from './input';
import { hoursBasisOf, maxContractHours, maxHours, type HoursBasis } from './hours-basis';
import { columnsOf, importSignature, parseCsv, type Column } from './import-text';
import type { Tx } from '../../db/tx';
import { lockRoleOrder } from './roles';

export { parseCsv };

/**
 * Team import: a list of people becomes a preview, and the
 * preview, once confirmed, becomes employees. A row with the `ID` column the
 * export writes, or with the email of someone already here, changes that
 * person instead of adding one. Confirming re-reads the same text inside the
 * write transaction rather than trusting the preview the browser holds, and
 * every row goes through `employeeInput` and `insertEmployee` or
 * `writeEmployeeUpdate` — the single-person form's own rules and writes.
 */

/** The request carrying it as JSON: a character may cost up to six bytes once escaped. */
export const IMPORT_BODY_BYTES = IMPORT_MAX_CHARS * 6 + 1024;

export type ImportRowError = { code: ImportRowErrorCode; value?: string };
export type ImportRowErrorCode = 'missing_first_name' | 'missing_last_name' | 'name_too_long' | 'bad_email'
  | 'duplicate_email' | 'email_taken' | 'no_role' | 'unknown_role' | 'no_location' | 'unknown_location'
  | 'bad_hours' | 'hours_order' | 'bad_birth_date' | 'bad_pay' | 'pay_both' | 'bad_agreed_hours' | 'unknown_id' | 'duplicate_person' | 'erased' | 'invalid';
/** What a ready row changes on an existing person; the preview names them. */
export type ImportChange = 'name' | 'email' | 'phone' | 'dateOfBirth' | 'hours' | 'roles' | 'locations' | 'pay' | 'agreedHours';
/** A person's own pay for every role (ADR 0044, 0046): euros an hour, or a monthly salary. */
export type ImportPay = { rate: string; per: 'hour' | 'month' };
/** The pay terms the import carries for one person: their own pay, and their agreed hours a week or a month (ADR 0045). */
export type ImportPayTerms = { pay: ImportPay | null; agreedHours: number | null };
/**
 * Payroll's side of the pay terms cells (ADR 0038: they are payroll's, not
 * people's): everyone's terms today, and the write of one person's changed
 * ones, null ending a figure. Runs on the import's own tenant transaction.
 */
export type ImportPayTermsStore = {
  load: (tx: Tx, businessId: string) => Promise<(employeeId: string) => ImportPayTerms>;
  write: (tx: Tx, businessId: string, employeeId: string, terms: Partial<ImportPayTerms>) => Promise<void>;
};
export type ImportRow = {
  /** The line in the file, header included, so the owner can find it. */
  line: number;
  /** `create` a new person, `update` an existing one, or `unchanged` when the row says what is already saved. */
  action: 'create' | 'update' | 'unchanged';
  /** The existing person the row matched, or null for a new one. */
  employeeId: string | null;
  changes: ImportChange[];
  firstName: string;
  lastName: string;
  email: string | null;
  roles: string[];
  locations: string[];
  minWeeklyHours: number | null;
  maxWeeklyHours: number | null;
  errors: ImportRowError[];
};
export type ImportFileError = 'import_empty' | 'import_columns' | 'import_too_many_rows' | 'import_pay_columns';

/**
 * Payroll's columns (ADR 0038): the person's own pay and their agreed hours,
 * which set the overtime threshold. Pay is the owner's (ADR 0049), so a
 * location manager's import refuses a file that has any of them rather than
 * reading it and leaving them out, and their export and table never carry them.
 */
const payrollColumns: readonly Column[] = ['hourlyRate', 'monthlySalary', 'agreedHours'];
/** What each export column holds, in `importExportHeaders`' order. */
const exportColumns: readonly Column[] = ['firstName', 'lastName', 'email', 'phone', 'roles', 'locations',
  'minWeeklyHours', 'maxWeeklyHours', 'dateOfBirth', 'hourlyRate', 'monthlySalary', 'agreedHours', 'id'];
/** The export columns a location manager gets: an allowlist, so a column added later stays out until named here. */
const managerExportColumns: readonly Column[] = ['firstName', 'lastName', 'email', 'phone', 'roles', 'locations',
  'minWeeklyHours', 'maxWeeklyHours', 'dateOfBirth', 'id'];
type Option = { id: string; name: string };
/** Roles and locations an import adds because the file names them and the business lacks them. */
export type NewOptions = { roles: Option[]; locations: Option[] };
/** A person already in the business, as the import compares and merges a row with them. */
export type ExistingEmployee = Pick<EmployeeInput, 'firstName' | 'lastName' | 'email' | 'phone' | 'dateOfBirth'
  | 'isMinor' | 'compulsoryEducation' | 'minWeeklyHours' | 'maxWeeklyHours' | 'summedWorkingTime' | 'roleIds' | 'locationIds'>
  & ImportPayTerms & { id: string; erased: boolean };
/** `hoursBasis` is the business's, which the hours cells are read in (ADR 0045). */
export type ImportContext = { roles: Option[]; locations: Option[]; employees: ExistingEmployee[]; hoursBasis: HoursBasis };
/**
 * A ready row: the input to write, and whose record it is when it changes
 * someone already here. `terms` are the pay terms to change: a figure, null
 * to end it, a key absent to leave that term alone.
 */
export type ImportWrite = { data: EmployeeInput; employeeId: string | null; terms: Partial<ImportPayTerms> };

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Euros with at most two decimals, a comma accepted: the Pay rates form's own rule (`rate` in payroll's pay-terms). */
const payPattern = /^\d{1,6}([.,]\d{1,2})?$/;
const list = (cell: string) => cell.split(/[,;|]/).map((name) => name.trim()).filter(Boolean);
// The export's guard against a spreadsheet running a cell as a formula, undone.
const unguard = (cell: string) => cell.replace(/^'(?=[=+\-@])/, '');

function hoursOf(cell: string | undefined, ceiling: number): number | null | 'bad' {
  const value = cell?.trim() ?? '';
  if (value === '') return null;
  if (!/^\d{1,3}$/.test(value) || Number(value) > ceiling) return 'bad';
  return Number(value);
}

/**
 * `YYYY-MM-DD`, the `DD.MM.YYYY` Estonian Excel saves, or the day number an
 * .xlsx date cell holds (days since 1899-12-30). Null when empty.
 */
function birthDateOf(cell: string): string | null | 'bad' {
  const value = cell.trim();
  if (value === '') return null;
  let iso: string | null = null;
  const dotted = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) iso = value;
  else if (dotted) iso = `${dotted[3]}-${dotted[2].padStart(2, '0')}-${dotted[1].padStart(2, '0')}`;
  else if (/^\d{4,5}$/.test(value)) iso = new Date(Date.UTC(1899, 11, 30) + Number(value) * 86_400_000).toISOString().slice(0, 10);
  if (!iso || !new Date(`${iso}T00:00:00Z`).toISOString().startsWith(iso)) return 'bad';
  return birthDateProblem(iso, new Date().toISOString().slice(0, 10)) ? 'bad' : iso;
}

/** Names against this tenant's own options, case-insensitively. */
function resolve(names: string[], options: Option[]) {
  const byName = new Map(options.map((option) => [option.name.trim().toLowerCase(), option.id]));
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const name of names) {
    const id = byName.get(name.toLowerCase());
    if (id) ids.push(id);
    else unknown.push(name);
  }
  return { ids, unknown };
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));
/** `12,5` over a stored `12.50` is not a change. */
const samePay = (a: ImportPay | null, b: ImportPay | null) => a === b || (a !== null && b !== null && a.per === b.per && Number(a.rate) === Number(b.rate));

function changesOf(data: EmployeeInput, before: ExistingEmployee): ImportChange[] {
  const changes: ImportChange[] = [];
  if (data.firstName !== before.firstName || data.lastName !== before.lastName) changes.push('name');
  if ((data.email ?? '').toLowerCase() !== (before.email ?? '').toLowerCase()) changes.push('email');
  if (data.phone !== before.phone) changes.push('phone');
  if (data.dateOfBirth !== before.dateOfBirth) changes.push('dateOfBirth');
  if (data.minWeeklyHours !== before.minWeeklyHours || data.maxWeeklyHours !== before.maxWeeklyHours) changes.push('hours');
  if (!sameSet(data.roleIds, before.roleIds)) changes.push('roles');
  if (!sameSet(data.locationIds, before.locationIds)) changes.push('locations');
  return changes;
}

/**
 * Pure: the file and what the tenant already holds in, rows with their
 * errors and the write each ready row will make out.
 *
 * A row is matched to an existing person by its `ID` cell, else by email. A
 * column the file leaves out keeps what that person already has; a column it
 * has but leaves empty clears the value, as emptying the field in the form does.
 */
export function evaluateImport(text: string, context: ImportContext, options: { createMissing?: boolean; withoutPay?: boolean } = {}):
  { error: ImportFileError } | { rows: ImportRow[]; writes: Map<number, ImportWrite>; created: NewOptions } {
  const [header, ...body] = parseCsv(text);
  if (!header || body.length === 0) return { error: 'import_empty' };
  if (body.length > IMPORT_MAX_ROWS) return { error: 'import_too_many_rows' };
  const columns = columnsOf(header);
  if (!columns.includes('firstName') || !columns.includes('lastName')) return { error: 'import_columns' };
  if (options.withoutPay && columns.some((column) => column && payrollColumns.includes(column))) return { error: 'import_pay_columns' };
  const cellOf = (cells: string[], column: Column) => {
    const index = columns.indexOf(column);
    return index === -1 ? undefined : unguard(cells[index] ?? '');
  };
  // With `createMissing` a role or location the business lacks is not a row's
  // error but a new option, given its id now so the rows can link to it; the
  // confirm inserts it under that id. Names the form would refuse stay unknown.
  const created: NewOptions = { roles: [], locations: [] };
  const withNew = (column: 'roles' | 'locations', known: Option[], made: Option[], valid: (name: string) => boolean) => {
    if (!options.createMissing || !columns.includes(column)) return known;
    const seen = new Set(known.map((option) => option.name.trim().toLowerCase()));
    for (const cells of body) {
      for (const name of list(cellOf(cells, column) ?? '')) {
        if (seen.has(name.toLowerCase()) || !valid(name)) continue;
        seen.add(name.toLowerCase());
        made.push({ id: crypto.randomUUID(), name });
      }
    }
    return [...known, ...made];
  };
  const roleOptions = withNew('roles', context.roles, created.roles, (name) => roleInput.shape.name.safeParse(name).success);
  const locationOptions = withNew('locations', context.locations, created.locations, (name) => locationInput.shape.name.safeParse(name).success);
  const roleNames = new Map(roleOptions.map((option) => [option.id, option.name]));
  const locationNames = new Map(locationOptions.map((option) => [option.id, option.name]));
  const byId = new Map(context.employees.map((person) => [person.id.toLowerCase(), person]));
  const byEmail = new Map(context.employees.filter((person) => !person.erased && person.email)
    .map((person) => [person.email!.trim().toLowerCase(), person]));

  const emailCounts = new Map<string, number>();
  const targetCounts = new Map<string, number>();
  const targets = body.map((cells) => {
    const email = cellOf(cells, 'email')?.trim().toLowerCase();
    if (email) emailCounts.set(email, (emailCounts.get(email) ?? 0) + 1);
    const id = cellOf(cells, 'id')?.trim().toLowerCase();
    const target = id ? byId.get(id) ?? null : email ? byEmail.get(email) ?? null : null;
    if (target) targetCounts.set(target.id, (targetCounts.get(target.id) ?? 0) + 1);
    return { id, target };
  });

  const rows: ImportRow[] = [];
  const writes = new Map<number, ImportWrite>();
  body.forEach((cells, index) => {
    const errors: ImportRowError[] = [];
    const { id, target } = targets[index];
    if (id && !target) errors.push({ code: 'unknown_id', value: id });
    else if (target?.erased) errors.push({ code: 'erased' });
    else if (target && (targetCounts.get(target.id) ?? 0) > 1) errors.push({ code: 'duplicate_person' });
    // What the row starts from: the person it changes, or a blank new one.
    const base = target ?? null;
    const read = (column: Column) => cellOf(cells, column);

    const firstName = read('firstName')?.trim() ?? '';
    const lastName = read('lastName')?.trim() ?? '';
    const emailCell = read('email');
    const email = emailCell === undefined ? base?.email ?? null : emailCell.trim() || null;
    const phoneCell = read('phone');
    const phone = phoneCell === undefined ? base?.phone ?? null : phoneCell.trim() || null;
    const birthCell = read('dateOfBirth');
    const dateOfBirth = birthCell === undefined ? base?.dateOfBirth ?? null : birthDateOf(birthCell);

    const weeklyCell = read('weeklyHours');
    // One "weekly hours" figure is a fixed contract: it is both bounds, unless
    // the file also names a bound of its own.
    const bound = (column: 'minWeeklyHours' | 'maxWeeklyHours') => {
      const cell = read(column);
      if (cell?.trim()) return hoursOf(cell, maxHours(context.hoursBasis));
      if (weeklyCell !== undefined) return hoursOf(weeklyCell, maxHours(context.hoursBasis));
      return cell !== undefined ? null : base?.[column] ?? null;
    };
    const min = bound('minWeeklyHours');
    const max = bound('maxWeeklyHours');

    // A row for someone this business cannot change says only that.
    if (errors.length && errors[0].code !== 'duplicate_person') {
      rows.push({
        line: index + 2, action: 'update', employeeId: null, changes: [], firstName, lastName, email,
        roles: [], locations: [], minWeeklyHours: null, maxWeeklyHours: null, errors,
      });
      return;
    }
    if (!firstName) errors.push({ code: 'missing_first_name' });
    if (!lastName) errors.push({ code: 'missing_last_name' });
    if (firstName.length > 100 || lastName.length > 100) errors.push({ code: 'name_too_long' });
    const key = email?.toLowerCase();
    const owner = key ? byEmail.get(key) : undefined;
    if (email && (email.length > 320 || !emailPattern.test(email))) errors.push({ code: 'bad_email', value: email });
    else if (key && emailCell !== undefined && (emailCounts.get(key) ?? 0) > 1) errors.push({ code: 'duplicate_email', value: email! });
    else if (owner && owner.id !== target?.id) errors.push({ code: 'email_taken', value: email! });
    if (dateOfBirth === 'bad') errors.push({ code: 'bad_birth_date', value: birthCell?.trim() });

    // A column the file leaves out keeps an existing person's links. For a new
    // person an empty cell means the only option when there is exactly one, as
    // the add-person panel preselects it.
    const links = (column: 'roles' | 'locations', all: Option[], existing: Option[], kept: string[] | undefined) => {
      const cell = read(column);
      if (cell === undefined && kept) return { names: [], ids: kept, unknown: [] as string[] };
      const names = list(cell ?? '');
      const match = resolve(names, all);
      if (names.length === 0 && existing.length === 1 && !kept) match.ids.push(existing[0].id);
      return { names, ...match };
    };
    const roleMatch = links('roles', roleOptions, context.roles, base?.roleIds);
    for (const name of roleMatch.unknown) errors.push({ code: 'unknown_role', value: name });
    // Someone here who already has none is not refused for still having none.
    if (roleMatch.ids.length === 0 && roleMatch.unknown.length === 0 && !(target && target.roleIds.length === 0)) errors.push({ code: 'no_role' });
    const locationMatch = links('locations', locationOptions, context.locations, base?.locationIds);
    for (const name of locationMatch.unknown) errors.push({ code: 'unknown_location', value: name });
    if (context.locations.length > 0 && locationMatch.ids.length === 0 && locationMatch.unknown.length === 0
      && !(target && target.locationIds.length === 0)) {
      errors.push({ code: 'no_location' });
    }

    if (min === 'bad' || max === 'bad') errors.push({ code: 'bad_hours' });
    else if (min !== null && max !== null && min > max) errors.push({ code: 'hours_order' });

    // One pay cell at most: an hourly rate or a monthly salary for every role.
    // Emptying the cell of the kind the person has ends their own pay; the
    // other kind's empty cell leaves it alone.
    const payCell = { hour: read('hourlyRate'), month: read('monthlySalary') };
    const typed = (['hour', 'month'] as const).filter((per) => payCell[per]?.trim());
    let pay: ImportPay | null = base?.pay ?? null;
    if (typed.length > 1) errors.push({ code: 'pay_both' });
    else if (typed.length === 1) {
      const value = payCell[typed[0]]!.trim();
      if (payPattern.test(value)) pay = { rate: value.replace(',', '.'), per: typed[0] };
      else errors.push({ code: 'bad_pay', value });
    } else if (pay && payCell[pay.per] !== undefined) pay = null;
    // Agreed hours, a week's or a month's by the business's basis (ADR 0045), in half hours as the form takes them.
    const agreedCell = read('agreedHours');
    let agreedHours: number | null | 'bad' = agreedCell === undefined ? base?.agreedHours ?? null : null;
    if (agreedCell?.trim()) {
      const value = Number(agreedCell.trim().replace(',', '.'));
      agreedHours = Number.isInteger(value * 2) && value > 0 && value <= maxContractHours(context.hoursBasis) ? value : 'bad';
      if (agreedHours === 'bad') errors.push({ code: 'bad_agreed_hours', value: agreedCell.trim() });
    }
    const terms: Partial<ImportPayTerms> = {
      ...(samePay(pay, base?.pay ?? null) ? {} : { pay }),
      ...(agreedHours === 'bad' || agreedHours === (base?.agreedHours ?? null) ? {} : { agreedHours }),
    };

    const row: ImportRow = {
      line: index + 2, action: target ? 'update' : 'create', employeeId: target?.id ?? null, changes: [],
      firstName, lastName, email,
      roles: roleMatch.names.length ? roleMatch.names : roleMatch.ids.map((roleId) => roleNames.get(roleId) ?? ''),
      locations: locationMatch.names.length ? locationMatch.names : locationMatch.ids.map((locationId) => locationNames.get(locationId) ?? ''),
      minWeeklyHours: typeof min === 'number' ? min : null, maxWeeklyHours: typeof max === 'number' ? max : null,
      errors,
    };
    if (errors.length === 0) {
      // The single-person form's schema is the last word, so nothing the
      // form would refuse gets in through a file.
      const parsed = employeeInput.safeParse({
        firstName, lastName, email, phone, dateOfBirth,
        isMinor: base?.isMinor ?? false, compulsoryEducation: base?.compulsoryEducation ?? false,
        summedWorkingTime: base?.summedWorkingTime ?? false,
        minWeeklyHours: row.minWeeklyHours, maxWeeklyHours: row.maxWeeklyHours,
        locationIds: locationMatch.ids, roleIds: roleMatch.ids,
      });
      if (!parsed.success) errors.push({ code: 'invalid' });
      else if (!target) writes.set(row.line, { data: parsed.data, employeeId: null, terms });
      else {
        row.changes = changesOf(parsed.data, target);
        if ('pay' in terms) row.changes.push('pay');
        if ('agreedHours' in terms) row.changes.push('agreedHours');
        if (row.changes.length === 0) row.action = 'unchanged';
        else writes.set(row.line, { data: parsed.data, employeeId: target.id, terms });
      }
    }
    rows.push(row);
  });
  // Only what a row that will be written links to; a row with a problem creates nothing.
  const linked = (made: Option[], pick: (data: EmployeeInput) => string[]) =>
    made.filter((option) => [...writes.values()].some((write) => pick(write.data).includes(option.id)));
  return { rows, writes, created: { roles: linked(created.roles, (data) => data.roleIds), locations: linked(created.locations, (data) => data.locationIds) } };
}

/**
 * What the import compares a file with. For a location manager (* ADR 0049) that is the people at their locations, only those locations on
 * them and as options, and no pay terms at all: payroll's store is not read.
 * Someone outside their scope is not in it, so a row naming them by ID is
 * `unknown_id`, as for an ID that does not exist.
 */
async function loadContext(tx: Tx, access: TenantStaffAccess, payTerms: ImportPayTermsStore): Promise<ImportContext> {
  const { businessId } = access;
  // `business` is the tenant root (no RLS); the id is the caller's own.
  const [tenant] = await tx.select({ hoursBasis: business.hoursBasis }).from(business).where(eq(business.id, businessId));
  const roles = await tx.select({ id: role.id, name: role.name }).from(role).where(eq(role.businessId, businessId));
  const locations = await tx.select({ id: location.id, name: location.name }).from(location)
    .where(and(eq(location.businessId, businessId), locationScope(access, location.id)));
  const people = await tx.select({
    id: employee.id, firstName: employee.firstName, lastName: employee.lastName, email: employee.email,
    phone: employee.phone, dateOfBirth: employee.dateOfBirth, isMinor: employee.isMinor,
    compulsoryEducation: employee.compulsoryEducation, minWeeklyHours: employee.minWeeklyHours,
    maxWeeklyHours: employee.maxWeeklyHours, summedWorkingTime: employee.summedWorkingTime, erasedAt: employee.erasedAt,
  }).from(employee).where(and(eq(employee.businessId, businessId), employeeScope(access, employee.id)));
  const roleLinks = await tx.select({ employeeId: employeeRole.employeeId, id: employeeRole.roleId })
    .from(employeeRole).where(eq(employeeRole.businessId, businessId));
  const locationLinks = (await tx.select({ employeeId: employeeLocation.employeeId, id: employeeLocation.locationId })
    .from(employeeLocation).where(eq(employeeLocation.businessId, businessId)))
    .filter((link) => inLocationScope(access, link.id));
  const termsOf = access.role === 'owner' ? await payTerms.load(tx, businessId) : () => ({ pay: null, agreedHours: null });
  const idsOf = (links: { employeeId: string; id: string }[], employeeId: string) =>
    links.filter((link) => link.employeeId === employeeId).map((link) => link.id);
  const employees = people.map(({ erasedAt, ...person }) => ({
    ...person, erased: erasedAt !== null, roleIds: idsOf(roleLinks, person.id), locationIds: idsOf(locationLinks, person.id), ...termsOf(person.id),
  }));
  return { roles, locations, employees, hoursBasis: hoursBasisOf(tenant?.hoursBasis) };
}

/** A manager adds no roles or locations (owner-only writes, ADR 0014) and sends no pay. */
const scopeOptions = (access: TenantStaffAccess, createMissing: boolean | undefined) =>
  access.role === 'owner' ? { createMissing } : { createMissing: false, withoutPay: true };

const previewInput = z.object({ csv: z.string().max(IMPORT_MAX_CHARS), createMissing: z.boolean().optional() }).strict();
const confirmInput = z.object({
  csv: z.string().max(IMPORT_MAX_CHARS),
  invite: z.boolean(),
  /** The table adds the roles and locations it names that the business lacks; the file import still refuses them. */
  createMissing: z.boolean().optional(),
  /**
   * What the owner saw each ready row write, as `importSignature` gives it;
   * anything else means the preview is stale.
   */
  expected: z.array(z.string().max(64)).min(1).max(IMPORT_MAX_ROWS),
}).strict();

type ImportError = OwnerAccessError | 'invalid_request' | ImportFileError;

/**
 * An owner imports anyone; a location manager the people at their locations,
 * as with the single-person create (ADR 0049). `payTerms` is payroll's
 * `importPayTerms`.
 */
export async function previewEmployeeImport(request: OwnerRequest, input: unknown, payTerms: ImportPayTermsStore):
  Promise<{ rows: ImportRow[]; newRoles: string[]; newLocations: string[] } | { error: ImportError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = previewInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const context = await withTenantContext(access.businessId, (tx) => loadContext(tx, access, payTerms));
  const result = evaluateImport(parsed.data.csv, context, scopeOptions(access, parsed.data.createMissing));
  if ('error' in result) return result;
  return { rows: result.rows, newRoles: result.created.roles.map((option) => option.name), newLocations: result.created.locations.map((option) => option.name) };
}

/**
 * Adds and changes every ready row in one transaction, and queues an
 * invitation for each new person with an address when asked. A failure
 * anywhere — a write, an invitation, the queue — rolls every row back.
 */
export async function importEmployees(request: OwnerRequest, input: unknown, locale: 'en' | 'et', payTerms: ImportPayTermsStore):
  Promise<{ created: number; updated: number; invited: number; newRoles: string[]; newLocations: string[] } | { error: ImportError } | { error: 'import_stale'; rows: ImportRow[] }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const parsed = confirmInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };
  const { csv, invite, expected } = parsed.data;

  return withTenantContext(access.businessId, async (tx) => {
    const result = evaluateImport(csv, await loadContext(tx, access, payTerms), scopeOptions(access, parsed.data.createMissing));
    if ('error' in result) return result;
    // Someone added a person or renamed a role since the preview: show the
    // owner the new one instead of writing a set they did not see.
    if (importSignature(result.rows).join() !== expected.join()) return { error: 'import_stale' as const, rows: result.rows };

    if (result.created.roles.length) {
      const existing = await lockRoleOrder(tx, access.businessId);
      const first = existing.length ? Math.max(...existing.map(row => row.position)) + 1 : 0;
      await tx.insert(role).values(result.created.roles.map((option, index) => ({ id: option.id, businessId: access.businessId, name: option.name, position: first + index })));
    }
    for (const option of result.created.locations) {
      await tx.insert(location).values({ id: option.id, businessId: access.businessId, name: option.name });
      await startPaidHoursSource(tx, access.businessId, option.id);
      await enqueueNewLocationCalendar(tx, access.businessId, option.id);
    }

    let created = 0;
    let invited = 0;
    for (const { data, employeeId, terms } of result.writes.values()) {
      let id = employeeId;
      if (employeeId) {
        // A manager's row names only their locations; the person's others are
        // the owner's and are kept, as in the single-person edit (ADR 0049).
        const kept = access.locationIds === 'all' ? [] : (await tx.select({ id: employeeLocation.locationId }).from(employeeLocation)
          .where(and(eq(employeeLocation.employeeId, employeeId), eq(employeeLocation.businessId, access.businessId))))
          .map((row) => row.id).filter((id) => !inLocationScope(access, id));
        const updated = await writeEmployeeUpdate(tx, access.businessId, employeeId, { ...data, locationIds: [...kept, ...data.locationIds] });
        if ('error' in updated) throw new Error(`employee_import_${updated.error}`);
      } else {
        const inserted = await insertEmployee(tx, access.businessId, data);
        if ('error' in inserted) throw new Error(`employee_import_${inserted.error}`);
        id = inserted.employee.id;
        created++;
        if (invite && data.email) {
          const invitation = await issueEmployeeInvitation(tx, access, id, locale);
          if ('invitation' in invitation) invited++;
        }
      }
      // The person's own pay for every role and their agreed hours, through
      // payroll; a manager's file has none (`withoutPay`), and this is never reached for them.
      if (access.role === 'owner' && Object.keys(terms).length) await payTerms.write(tx, access.businessId, id!, terms);
    }
    return {
      created, updated: result.writes.size - created, invited,
      newRoles: result.created.roles.map((option) => option.name), newLocations: result.created.locations.map((option) => option.name),
    };
  });
}

/**
 * Everyone in the business as the import reads them back: the
 * columns in `headers`' order, which is the import's own, and the `ID` that
 * matches each row to its person. Erased people are left out: their record
 * cannot be changed (§2.5). A location manager gets the people at their
 * locations without payroll's columns, header included.
 */
export async function exportEmployees(request: OwnerRequest, headers: string[], payTerms: ImportPayTermsStore):
  Promise<{ rows: (string | number | null)[][] } | { error: OwnerAccessError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  const context = await withTenantContext(access.businessId, (tx) => loadContext(tx, access, payTerms));
  const names = (ids: string[], options: Option[]) =>
    options.filter((option) => ids.includes(option.id)).map((option) => option.name).join(', ');
  const people = context.employees.filter((person) => !person.erased)
    .sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName));
  // By position, not by `headers`' wording, so a renamed translation cannot let a pay column through.
  const shown = (_: unknown, index: number) => managerExportColumns.includes(exportColumns[index]);
  return {
    rows: [headers, ...people.map((person) => [
      person.firstName, person.lastName, person.email, person.phone,
      names(person.roleIds, context.roles), names(person.locationIds, context.locations),
      person.minWeeklyHours, person.maxWeeklyHours, person.dateOfBirth,
      person.pay?.per === 'hour' ? Number(person.pay.rate) : null, person.pay?.per === 'month' ? Number(person.pay.rate) : null, person.agreedHours, person.id,
    ])].map((row) => access.role === 'owner' ? row : row.filter(shown)),
  };
}
