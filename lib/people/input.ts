import { z } from 'zod';
import { MAX_MONTHLY_HOURS } from './hours-basis';

export { MAX_WEEKLY_HOURS } from './hours-basis';

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uuidValue = z.string().regex(uuidPattern);
// Trim first, then require content: a whitespace-only name is not a name.
const requiredText = (max: number) => z.string().max(max).transform((value) => value.trim())
  .refine((value) => value.length > 0 && !value.includes('\0'));
const nullableText = (max: number) => z.union([z.string().max(max), z.null()])
  .transform((value) => (typeof value === 'string' ? value.trim() : '') || null);
// Team import: rows per file, and characters, roughly 200 generous rows.
export const IMPORT_MAX_ROWS = 200;
export const IMPORT_MAX_CHARS = 60_000;
// The monthly ceiling; a weekly business is held to its own in the write (`insertEmployee`).
const hours = z.union([z.number().int().min(0).max(MAX_MONTHLY_HOURS), z.null()]);
// Calendar-real dates only: `2026-02-30` parses but does not round-trip.
export const isoDateValue = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
});
/**
 * The youngest anyone may work in Estonia: 7, for light work in culture, art,
 * sport or advertising (TLS §7(3)). Younger is not a person on a rota but a
 * typo — as is "tomorrow", or 120 years ago — and a wrong year would silently
 * make an adult a minor, or the reverse. Not 13: the minor rules keep an
 * under-13 bracket (scheduling.md §3.4).
 */
export const MIN_WORKING_AGE = 7;

/** Why `value` (`YYYY-MM-DD`) is not a plausible date of birth on `today`, or null. Shared by the forms and the API. */
export function birthDateProblem(value: string, today: string): 'birthFuture' | 'birthTooYoung' | 'birthTooOld' | null {
  const yearsAgo = (years: number) => `${Number(today.slice(0, 4)) - years}${today.slice(4)}`;
  if (value > today) return 'birthFuture';
  if (value > yearsAgo(MIN_WORKING_AGE)) return 'birthTooYoung';
  if (value < yearsAgo(120)) return 'birthTooOld';
  return null;
}

const birthDate = z.union([
  isoDateValue.refine((value) => birthDateProblem(value, new Date().toISOString().slice(0, 10)) === null),
  z.null(),
]);
const idList = (max: number) => z.array(uuidValue).max(max).transform((ids) => [...new Set(ids)]);

export const locationInput = z.object({
  name: requiredText(200),
  accountingPeriodWeeks: z.number().int().min(1).max(52).nullable(),
}).strict();

export const roleInput = z.object({ name: requiredText(100) }).strict();

const employeeFields = z.object({
  firstName: requiredText(100),
  lastName: requiredText(100),
  email: nullableText(320).refine((value) => value === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)),
  phone: nullableText(40),
  isMinor: z.boolean(),
  compulsoryEducation: z.boolean(),
  dateOfBirth: birthDate,
  minWeeklyHours: hours,
  maxWeeklyHours: hours,
  // TLS §52(2), §3.3 "Weekly rest". Defaulted rather than required because the
  // add-a-person panel asks for a new hire's identity, not their contract
  // terms, and "nobody agreed to it" is the answer that keeps weekly rest at
  // the standard figure.
  summedWorkingTime: z.boolean().default(false),
  // Optional with no default: the import and older callers do not
  // send it, and a default would switch the person's trust off on their save.
  locationIds: idList(100),
  roleIds: idList(100),
  // Omitted by older API and import clients: preserve the existing selection.
  mainRoleId: uuidValue.nullable().optional(),
}).strict();

/** The four fields a person keeps about themselves on Me, validated exactly as the owner's form is. */
export const myProfileInput = employeeFields.pick({ firstName: true, lastName: true, phone: true, dateOfBirth: true }).strict();

export const employeeInput = employeeFields.refine(({ minWeeklyHours, maxWeeklyHours }) =>
  minWeeklyHours === null || maxWeeklyHours === null || minWeeklyHours <= maxWeeklyHours)
  .refine(({ mainRoleId, roleIds }) => !mainRoleId || roleIds.includes(mainRoleId))
  // Only a minor can be in compulsory education; the form already refuses the
  // combination, and this refuses it for every other caller too.
  .refine(({ isMinor, compulsoryEducation }) => isMinor || !compulsoryEducation);

export type EmployeeInput = z.output<typeof employeeInput>;
