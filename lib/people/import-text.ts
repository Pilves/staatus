/**
 * The text side of the team import, shared by the server
 * check and the browser panel: which column a header names, CSV in and out,
 * and the sheet of an Excel file that holds the people.
 */
import type { ImportRow } from './import';
import type { Sheet } from './xlsx';

export type Column = 'id' | 'firstName' | 'lastName' | 'email' | 'phone' | 'dateOfBirth' | 'roles' | 'locations'
  | 'minWeeklyHours' | 'maxWeeklyHours' | 'weeklyHours' | 'hourlyRate' | 'monthlySalary' | 'agreedHours';

// Header names are compared lower-cased, without diacritics or anything that
// is not a letter, so "First name", "first_name" and "E-post" all match. The
// Estonian names are the ones the template and the export offer in Estonian;
// "Job title" and "Venue" are what a hospitality staff list calls them.
const headerNames: Record<string, Column> = {
  id: 'id',
  firstname: 'firstName', givenname: 'firstName', eesnimi: 'firstName',
  lastname: 'lastName', surname: 'lastName', familyname: 'lastName', perekonnanimi: 'lastName', perenimi: 'lastName',
  email: 'email', emailaddress: 'email', epost: 'email', epostiaadress: 'email',
  phone: 'phone', phonenumber: 'phone', mobile: 'phone', telephone: 'phone', telefon: 'phone', telefoninumber: 'phone', mobiil: 'phone',
  dateofbirth: 'dateOfBirth', birthdate: 'dateOfBirth', birthday: 'dateOfBirth', sunnikuupaev: 'dateOfBirth', sunniaeg: 'dateOfBirth',
  role: 'roles', roles: 'roles', roll: 'roles', rollid: 'roles',
  job: 'roles', jobs: 'roles', jobtitle: 'roles', jobtitles: 'roles', position: 'roles', positions: 'roles', amet: 'roles', ametikoht: 'roles',
  location: 'locations', locations: 'locations', asukoht: 'locations', asukohad: 'locations', tookoht: 'locations', tookohad: 'locations',
  venue: 'locations', venues: 'locations', workplace: 'locations', workplaces: 'locations',
  minweeklyhours: 'minWeeklyHours', minhours: 'minWeeklyHours', minnadalatunnid: 'minWeeklyHours',
  maxweeklyhours: 'maxWeeklyHours', maxhours: 'maxWeeklyHours', maxnadalatunnid: 'maxWeeklyHours',
  weeklyhours: 'weeklyHours', contracthours: 'weeklyHours', weeklycontracthours: 'weeklyHours',
  nadalatunnid: 'weeklyHours', lepingutunnid: 'weeklyHours', hoursperweek: 'weeklyHours', tundenadalas: 'weeklyHours',
  hourlyrate: 'hourlyRate', hourlyrateeur: 'hourlyRate', hourlypay: 'hourlyRate', rate: 'hourlyRate', tunnitasu: 'hourlyRate', tunnitasueur: 'hourlyRate', tunnihind: 'hourlyRate',
  agreedhours: 'agreedHours', agreedweeklyhours: 'agreedHours', agreedmonthlyhours: 'agreedHours', agreedhoursaweek: 'agreedHours', agreedhoursamonth: 'agreedHours',
  kokkulepitudtunnid: 'agreedHours', kokkulepitudnadalatunnid: 'agreedHours', kokkulepitudkuutunnid: 'agreedHours',
  monthlysalary: 'monthlySalary', monthlysalaryeur: 'monthlySalary', salary: 'monthlySalary', kuupalk: 'monthlySalary', kuupalkeur: 'monthlySalary', palk: 'monthlySalary',
};

const headerKey = (value: string) => value.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

/**
 * RFC 4180 with the two things spreadsheets actually send: a UTF-8 BOM, and
 * `;` as the separator (Excel in an Estonian locale, where `,` is the decimal
 * mark). The separator is whichever of `;`, `,` or tab is most common outside
 * quotes on the first line. Blank lines are dropped.
 */
export function parseCsv(text: string): string[][] {
  const source = text.replace(/^﻿/, '');
  const firstLine = source.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
  const separator = [';', ',', '\t']
    .map((candidate) => ({ candidate, count: firstLine.split(candidate).length }))
    .sort((a, b) => b.count - a.count)[0].candidate;

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quoted) {
      if (char !== '"') field += char;
      else if (source[index + 1] === '"') { field += '"'; index++; }
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === separator) { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  row.push(field);
  rows.push(row);
  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ''));
}

/** The column each header cell names, or undefined for one the import does not read. */
export const columnsOf = (header: string[]) => header.map((name): Column | undefined => headerNames[headerKey(name)]);

/**
 * The people in an Excel file as CSV text for the check: the first sheet whose
 * first row names First name and Last name, so a workbook with a "Read me" tab
 * in front still works. Null when no sheet does.
 */
export function sheetAsCsv(sheets: Sheet[]): string | null {
  for (const { rows } of sheets) {
    const filled = rows.filter((cells) => cells.some((cell) => cell.trim() !== ''));
    const columns = columnsOf(filled[0] ?? []);
    if (!columns.includes('firstName') || !columns.includes('lastName')) continue;
    const cell = (value: string) => (/[",;\t\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
    return filled.map((cells) => cells.map(cell).join(',')).join('\n');
  }
  return null;
}

/**
 * Which rows write, and to whom: the line and the person it changes, or `new`.
 * The panel sends the preview's; the confirm compares it with its own.
 */
export const importSignature = (rows: ImportRow[]) => rows
  .filter((row) => row.errors.length === 0 && row.action !== 'unchanged')
  .map((row) => `${row.line}:${row.employeeId ?? 'new'}`);
