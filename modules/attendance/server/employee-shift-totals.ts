/** Entries from a shift remain together when clocking out for a break. */
export function groupShiftEntries<T extends { id: string; shiftId: string | null; clockedInAt: string }>(entries: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const entry of [...entries].sort((a, b) => b.clockedInAt.localeCompare(a.clockedInAt))) {
    const key = entry.shiftId ?? entry.id;
    const group = groups.get(key);
    if (group) group.push(entry); else groups.set(key, [entry]);
  }
  return [...groups.values()];
}

/** Sum worked intervals only; gaps between them are breaks. */
export function clockedHours(entries: { status: string; clockedInAt: string; clockedOutAt: string | null }[], now: Date): number {
  return entries.reduce((sum, entry) => {
    if (entry.status === 'voided') return sum;
    const end = entry.clockedOutAt ? new Date(entry.clockedOutAt) : now;
    return sum + Math.max(0, end.getTime() - new Date(entry.clockedInAt).getTime());
  }, 0) / 3_600_000;
}
