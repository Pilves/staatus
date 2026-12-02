import type { UnfilledReasons } from './generator/types';

/**
 * The draft against the current published schedule
 * (the project documentation §3.1 step 3).
 *
 * Pure: `diffShifts` reads nothing but the rows it is handed, so every rule
 * below is testable without a database. The read op in `review.ts` owns the
 * query; this owns what the two sides mean.
 *
 * Shift ids do not survive a regeneration — materialisation rebuilds every
 * non-override shift and copies the published overrides under new ids
 * — so the sides are matched on what a shift *is*: location, role, exact
 * time range and planned break. A break changes the hours a shift pays (ADR
 * 0059), so a new break reads as the shift changed: the old one removed and
 * the new one added, which the review pairs on one line. One slot holds as many shifts as its staffing target's headcount,
 * so matching is per slot and by multiset: whoever kept their shift is paired
 * first, then the leftovers pair off in id order.
 *
 * The four categories are mutually exclusive over draft shifts and `unfilled`
 * wins all of them. A draft shift with no employee is reported as unfilled
 * whether it is new, reassigned or untouched, because §3.1 forbids omitting one
 * and a gap the manager has to fill is not usefully described as "changed".
 */

/** What names a shift on the review screen, on either side of the diff. */
type DiffShift = {
  shiftId: string;
  locationId: string;
  roleId: string;
  start: Date;
  end: Date;
  /** Planned unpaid break in minutes; absent reads as none. */
  breakMinutes?: number;
};

/** One shift row from either side. `reasons` is only ever set on draft rows. */
export type DiffShiftRow = DiffShift & {
  employeeId: string | null;
  isManualOverride: boolean;
  /** The manager's note. Never a shift change; only `noted` reads it. */
  note?: string | null;
  /** The last run's rejection counts for this shift, when it recorded any. */
  reasons?: UnfilledReasons | null;
};

type UnfilledEntry = DiffShift & {
  /** All-zero `reasons` reads as "the run never considered it" (§3.2). */
  isManualOverride: boolean;
  /** Whoever the published version had in this slot, if it had one. */
  previousEmployeeId: string | null;
  /**
   * From the last generation run, not from the draft as it stands: a shift
   * emptied by hand afterwards carries no row and reads as null (ADR 0010).
   */
  reasons: UnfilledReasons | null;
};

type ChangedEntry = DiffShift & {
  /** Null when the published shift was open and the draft filled it. */
  previousEmployeeId: string | null;
  employeeId: string;
};

type AddedEntry = DiffShift & { employeeId: string };

/** A published shift the draft has no counterpart for; it may have been open. */
type RemovedEntry = DiffShift & { employeeId: string | null };

/** Unfilled first, and never omitted (§3.1 step 3). */
export type DiffResult = {
  unfilled: UnfilledEntry[];
  added: AddedEntry[];
  changed: ChangedEntry[];
  removed: RemovedEntry[];
  /**
   * Draft shifts whose note differs from their published counterpart's,
   * whatever else they are listed as. Not a change of the shift (§3.1): it
   * notifies nobody, but it is something the draft has to publish.
   */
  noted: DiffShift[];
};

type Slot = { draft: DiffShiftRow[]; published: DiffShiftRow[] };

export const slotKey = (s: DiffShift): string =>
  `${s.locationId}\u0000${s.roleId}\u0000${s.start.getTime()}\u0000${s.end.getTime()}\u0000${s.breakMinutes ?? 0}`;

const byId = (a: DiffShift, b: DiffShift): number =>
  a.shiftId < b.shiftId ? -1 : a.shiftId > b.shiftId ? 1 : 0;

const byStart = (a: DiffShift, b: DiffShift): number =>
  a.start.getTime() - b.start.getTime() || byId(a, b);

const shiftOf = ({ shiftId, locationId, roleId, start, end, breakMinutes }: DiffShift): DiffShift =>
  ({ shiftId, locationId, roleId, start, end, breakMinutes });

export function diffShifts(draft: DiffShiftRow[], published: DiffShiftRow[]): DiffResult {
  const slots = new Map<string, Slot>();
  const slotOf = (row: DiffShiftRow): Slot => {
    const key = slotKey(row);
    const found = slots.get(key);
    if (found) return found;
    const created: Slot = { draft: [], published: [] };
    slots.set(key, created);
    return created;
  };
  for (const row of draft) slotOf(row).draft.push(row);
  for (const row of published) slotOf(row).published.push(row);

  const result: DiffResult = { unfilled: [], added: [], changed: [], removed: [], noted: [] };

  for (const slot of slots.values()) {
    const rows = [...slot.draft].sort(byId);
    const spare = [...slot.published].sort(byId);
    const prior: (DiffShiftRow | undefined)[] = rows.map(() => undefined);

    // Keeping the same employee — or staying open — is never a reassignment,
    // so those pair first; otherwise two people who swapped shifts inside one
    // slot could take each other's counterpart and both read as changed. Then
    // the leftovers pair off in id order. Within each, the same note pairs
    // before a different one, so shifts copied with their notes never read as
    // edited notes; without notes the pairing is exactly as before.
    const note = (row: DiffShiftRow) => row.note ?? null;
    const passes: ((s: DiffShiftRow, row: DiffShiftRow) => boolean)[] = [
      (s, row) => s.employeeId === row.employeeId && note(s) === note(row),
      (s, row) => s.employeeId === row.employeeId,
      (s, row) => note(s) === note(row),
      () => true,
    ];
    for (const fits of passes) {
      rows.forEach((row, i) => {
        if (prior[i]) return;
        const match = spare.findIndex((s) => fits(s, row));
        if (match >= 0) prior[i] = spare.splice(match, 1)[0];
      });
    }

    rows.forEach((row, i) => {
      const before = prior[i];
      if (before && note(before) !== note(row)) result.noted.push(shiftOf(row));
      if (row.employeeId === null) {
        result.unfilled.push({
          ...shiftOf(row),
          isManualOverride: row.isManualOverride,
          previousEmployeeId: before?.employeeId ?? null,
          reasons: row.reasons ?? null,
        });
      } else if (!before) {
        result.added.push({ ...shiftOf(row), employeeId: row.employeeId });
      } else if (before.employeeId !== row.employeeId) {
        result.changed.push({
          ...shiftOf(row),
          previousEmployeeId: before.employeeId,
          employeeId: row.employeeId,
        });
      }
    });

    // Whatever nothing in the draft paired with: the slot shrank or vanished.
    for (const row of spare) {
      result.removed.push({ ...shiftOf(row), employeeId: row.employeeId });
    }
  }

  result.unfilled.sort(byStart);
  result.added.sort(byStart);
  result.changed.sort(byStart);
  result.removed.sort(byStart);
  result.noted.sort(byStart);
  return result;
}

/**
 * Everyone a next version touches: whoever gained, lost or was moved off a
 * shift, including the previous holder of a slot the new version left open.
 * One rule for `publish-notify.ts`, which tells them, and `review.ts`, which
 * counts them on the publish button.
 */
export function affectedBy(diff: DiffResult): Set<string> {
  const people = new Set<string>();
  for (const entry of diff.added) people.add(entry.employeeId);
  for (const entry of diff.changed) {
    people.add(entry.employeeId);
    if (entry.previousEmployeeId) people.add(entry.previousEmployeeId);
  }
  for (const entry of diff.removed) if (entry.employeeId) people.add(entry.employeeId);
  for (const entry of diff.unfilled) if (entry.previousEmployeeId) people.add(entry.previousEmployeeId);
  return people;
}
