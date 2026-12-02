/** A successful draft edit, expressed as guarded before/after changes. */
export type CalendarHistoryStep<T> = { before: T | null; after: T | null };
export type CalendarHistoryEntry<T> = { id?: string; label: string; steps: CalendarHistoryStep<T>[] };

/** An inverse reverses both each change and the order of a composite edit. */
export function inverseCalendarHistory<T>(entry: CalendarHistoryEntry<T>): CalendarHistoryEntry<T> {
  return { ...entry, steps: entry.steps.toReversed().map(({ before, after }) => ({ before: after, after: before })) };
}

/** Per-page history. The caller must apply all steps atomically or refuse all. */
export class CalendarHistory<T> {
  private undoEntries: CalendarHistoryEntry<T>[] = [];
  private redoEntries: CalendarHistoryEntry<T>[] = [];
  private pending = false;
  private generation = 0;

  get undo() { return this.undoEntries.at(-1); }
  get redo() { return this.redoEntries.at(-1); }

  record(entry: CalendarHistoryEntry<T>) {
    // An opaque server-authored record may change staffing configuration only.
    if (this.pending || (!entry.id && !entry.steps.length)) return false;
    this.undoEntries.push(entry);
    this.redoEntries = [];
    return true;
  }

  clear() {
    this.generation++;
    this.undoEntries = [];
    this.redoEntries = [];
  }

  async apply(direction: 'undo' | 'redo', write: (entry: CalendarHistoryEntry<T>) => Promise<boolean>) {
    if (this.pending) return false;
    const source = direction === 'undo' ? this.undoEntries : this.redoEntries;
    const entry = source.pop();
    if (!entry) return false;
    this.pending = true;
    const generation = this.generation;
    try {
      const success = await write(direction === 'undo' ? inverseCalendarHistory(entry) : entry);
      if (success && generation === this.generation) (direction === 'undo' ? this.redoEntries : this.undoEntries).push(entry);
      return success && generation === this.generation;
    } catch {
      return false;
    } finally {
      this.pending = false;
    }
  }
}
