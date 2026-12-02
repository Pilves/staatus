/** Calendar months, never fixed 30-day offsets; input is the tenant's local day. */
export function upcomingMonths(today: string) {
  const [year, month] = today.split('-').map(Number);
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  return [0, 1, 2, 3].map(offset => ({
    startDate: iso(new Date(Date.UTC(year, month - 1 + offset, 1))),
    endDate: iso(new Date(Date.UTC(year, month + offset, 0))),
    offset,
  }));
}
