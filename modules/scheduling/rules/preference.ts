/**
 * Employee scheduling preference, the scoring half (ADR 0017).
 *
 * Pure, and here beside `softAvailabilityScore` because it is that function's
 * peer: both turn a candidate into a number the §3.4 step 7 sort reads, and
 * neither may reach a database. The portal read/write lives in
 * `modules/scheduling/server/employee-preferences.ts`.
 *
 * Soft only. The score orders candidates that already passed every hard
 * filter, so no choice an employee makes here can produce a schedule the rules
 * forbid.
 */

/** Mirrors `public.scheduling_preference`; `tests/employee-preferences.test.ts` holds the two together. */
export const PREFERENCES = ['stable', 'balanced', 'varied'] as const;

export type SchedulingPreference = (typeof PREFERENCES)[number];

export const DEFAULT_PREFERENCE: SchedulingPreference = 'balanced';

/**
 * How far back the generator looks for the patterns a preference is measured
 * against. Four weeks is the default accounting period, so `stable` settles on
 * the rhythm of roughly the last month rather than on a year-old habit an
 * employee has since dropped.
 */
export const HISTORY_WEEKS = 4;

/** The column is `NOT NULL DEFAULT 'balanced'`, so this only guards a widened enum. */
export function parsePreference(value: unknown): SchedulingPreference {
  return PREFERENCES.includes(value as SchedulingPreference)
    ? (value as SchedulingPreference)
    : DEFAULT_PREFERENCE;
}

/**
 * One shift an employee already worked, reduced to the four fields the
 * preference is about: the local weekday, the local start time, the location
 * and the role. Only published, non-superseded shifts become patterns — a
 * draft is the owner's working copy and a superseded version is a schedule
 * that was replaced, so neither is a rhythm the employee ever lived.
 */
export type HistoryPattern = {
  employeeId: string;
  /** ISO-8601 weekday, 1 = Monday … 7 = Sunday, matching `localParts`. */
  weekday: number;
  /** Minutes past local midnight. */
  startMinutes: number;
  locationId: string;
  roleId: string;
};

/** The same four fields for a shift being considered, without an owner. */
export type CandidatePattern = Omit<HistoryPattern, 'employeeId'>;

const key = (employeeId: string, p: CandidatePattern): string =>
  `${employeeId}\u0000${p.weekday}\u0000${p.startMinutes}\u0000${p.locationId}\u0000${p.roleId}`;

/** How often each employee repeated each pattern, built once per run. */
export type HistoryIndex = ReadonlyMap<string, number>;

export function indexHistory(history: readonly HistoryPattern[]): HistoryIndex {
  const counts = new Map<string, number>();
  for (const pattern of history) {
    const k = key(pattern.employeeId, pattern);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

/**
 * The tiebreaker value, higher is better, for putting `candidate` on
 * `employeeId`. Deterministic and integral: the number of times this employee
 * already worked exactly this pattern in the history window, signed by the
 * preference.
 *
 * - `stable` → `+repeats`: the more established the rhythm, the stronger the pull.
 * - `varied` → `−repeats`: the same count pushes the employee away from it.
 * - `balanced` → `0` for every candidate, which is why the default changes no
 *   schedule any existing tenant would have generated before this package.
 *
 * A pattern nobody has worked scores 0 under all three, so a preference never
 * decides anything about genuinely new work.
 */
export function preferenceScore(
  preference: SchedulingPreference,
  employeeId: string,
  candidate: CandidatePattern,
  history: HistoryIndex,
): number {
  if (preference === 'balanced') return 0;
  const repeats = history.get(key(employeeId, candidate)) ?? 0;
  // Guarded so `varied` answers `0` rather than `-0` for a pattern nobody worked.
  if (repeats === 0) return 0;
  return preference === 'stable' ? repeats : -repeats;
}
