/** Inclusive local calendar dates. Null weeks means one calendar month. */
export function accountingDates(to: string, weeks: number | null): { from: string; to: string; weeks: number } {
  const end = new Date(`${to}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 1);
  const start = new Date(end);
  if (weeks === null) {
    // Clamp to the previous month's last day, as PostgreSQL calendar intervals do.
    const day = start.getUTCDate();
    start.setUTCDate(1);
    start.setUTCMonth(start.getUTCMonth() - 1);
    const last = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
    start.setUTCDate(Math.min(day, last));
  } else {
    start.setUTCDate(start.getUTCDate() - weeks * 7);
  }
  return { from: start.toISOString().slice(0, 10), to, weeks: (end.getTime() - start.getTime()) / 604_800_000 };
}

/** Scheduling's calendar-month window; historical payroll windows keep their original keys. */
export function schedulingAccountingDates(date: string, weeks: number | null): { from: string; to: string; weeks: number } {
  if (weeks !== null) return accountingDates(date, weeks);
  const start = new Date(`${date}T00:00:00Z`);
  start.setUTCDate(1);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return {
    from: start.toISOString().slice(0, 10),
    to: new Date(end.getTime() - 86_400_000).toISOString().slice(0, 10),
    weeks: (end.getTime() - start.getTime()) / 604_800_000,
  };
}
