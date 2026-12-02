type ExceptionRow = { exceptionDate: string; isAvailable: boolean; startTime: string | null; endTime: string | null; kind: 'hard' | 'soft' };

/**
 * Exceptions as the owner reads them: one line per run of consecutive days
 * with the same answer, so a month of leave is one line, and a day stored
 * twice with the same answer is printed once. `rows` come sorted by date.
 */
export function exceptionRuns<T extends ExceptionRow>(rows: T[]): (T & { lastDate: string })[] {
  const same = (a: ExceptionRow, b: ExceptionRow) =>
    a.isAvailable === b.isAvailable && a.startTime === b.startTime && a.endTime === b.endTime && a.kind === b.kind;
  const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const runs: (T & { lastDate: string })[] = [];
  for (const row of rows) {
    const run = runs.findLast((candidate) => same(candidate, row)
      && (candidate.lastDate === row.exceptionDate || nextDay(candidate.lastDate) === row.exceptionDate));
    if (run) run.lastDate = row.exceptionDate;
    else runs.push({ ...row, lastDate: row.exceptionDate });
  }
  return runs;
}

/**
 * The `exceptionsCount` arguments both the person page and its availability
 * panel print: exceptions are runs, and the days they cover are named only
 * when that differs (`days: 0` leaves them out).
 */
export function exceptionCount(rows: ExceptionRow[]): { count: number; days: number } {
  const count = exceptionRuns(rows).length;
  const days = new Set(rows.map((row) => row.exceptionDate)).size;
  return { count, days: days === count ? 0 : days };
}
