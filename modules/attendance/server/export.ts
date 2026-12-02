import type { OwnerRequest } from '../../../lib/auth/tenant-access';
import { localParts } from '../../scheduling/rules/zoned';
import { getPeriodAttendance, type ReportError } from './report';
import type { DayRow } from './types';
import { counts } from './variance';

/**
 * The period report as a file (T&A design §2 "Export"): one record per
 * `DayRow`, built from `getPeriodAttendance` rather than from a query of its
 * own, so the file is the screen by construction.
 *
 * No pay, rate or cost column, and `public.employee.pay_rate` is not read: the
 * file carries minutes and payroll multiplies them elsewhere (design §1,
 * decision 3).
 */

/** RFC 4180 §2.2: CRLF ends every record, the header and the last one included. */
const CRLF = '\r\n';

/**
 * Fixed and in this order. Downstream payroll imports are column-positional,
 * so a header change is a breaking change to make deliberately, not a side
 * effect of a new field on `DayRow`.
 */
export const CSV_COLUMNS = [
  'employee',
  'date',
  'location',
  'kind',
  'scheduled_start',
  'scheduled_end',
  'clocked_in',
  'clocked_out',
  'scheduled_minutes',
  'actual_minutes',
  'variance_minutes',
  'status',
  'corrected',
] as const;

export type CsvExport = { csv: string; filename: string };

/**
 * `;` between fields and a UTF-8 byte order mark, as the payroll file
 * (`payrollCsv`): what Excel in an Estonian locale opens as columns, with
 * "Mägi" intact, without the import wizard.
 */
const SEPARATOR = ';';
const BOM = '\uFEFF';

/** RFC 4180 §2.6/2.7 with `;` as the separator. Everything else is written bare, so the file stays readable. */
function field(value: string): string {
  return /[";\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** A name a spreadsheet would run as a formula gets a leading apostrophe, as in the payroll file. */
function text(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** `YYYY-MM-DD HH:MM` in the tenant's zone — the clock a dispute is argued from. */
function localStamp(at: Date | null | undefined, timeZone: string): string {
  if (!at) return '';
  const { date, minutes } = localParts(at, timeZone);
  return `${date} ${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/**
 * One record. The clock span is the first and last *counted* entry — `counts`
 * is `variance.ts`', so a voided entry is off the clock exactly as it is out of
 * the minutes — and a day split by a break is one record whose span is wider
 * than `actual_minutes`, which sums the pieces. An empty field means there was
 * nothing to print: no shift, or an entry still open.
 */
function line(row: DayRow, timeZone: string): string {
  const counted = row.entries.filter(counts);

  return [
    text(row.employeeName),
    row.date,
    text(row.locationName),
    row.shifts.length > 0 ? 'scheduled' : 'unscheduled',
    localStamp(row.shifts[0]?.start, timeZone),
    localStamp(row.shifts.at(-1)?.end, timeZone),
    localStamp(counted[0]?.clockedInAt, timeZone),
    localStamp(counted.at(-1)?.clockedOutAt, timeZone),
    String(row.scheduledMinutes),
    String(row.actualMinutes),
    String(row.varianceMinutes),
    row.status,
    row.corrected ? 'yes' : 'no',
  ].map(field).join(SEPARATOR);
}

/**
 * `{ from, to, locationId? }`, validated by `getPeriodAttendance` itself: the
 * export is the period report, so it cannot accept a range the report would
 * refuse and every error code is the report's.
 *
 * An empty period still returns the header row, because a file that opens to
 * no columns reads as a broken download rather than as a quiet month.
 */
export async function exportPeriodCsv(
  request: OwnerRequest,
  query: unknown,
): Promise<CsvExport | { error: ReportError }> {
  const report = await getPeriodAttendance(request, query);
  if ('error' in report) return report;

  const rows = report.employees.flatMap((employee) => employee.days);
  const csv = BOM + [
    CSV_COLUMNS.join(SEPARATOR),
    ...rows.map((row) => line(row, report.timeZone)),
    '',
  ].join(CRLF);

  // The range the report answered on, not the caller's spelling of it.
  return { csv, filename: `staatus-attendance-${report.range.from}-${report.range.to}.csv` };
}
