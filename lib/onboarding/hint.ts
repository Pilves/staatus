/**
 * Which first-run tip a screen shows (docs/design/onboarding-2026-09.md §2, §5).
 * Pure: the facts are read elsewhere, so the priority order is testable
 * without a database.
 */

/** The first-run window: two rota cycles for a café. */
export const FIRST_RUN_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Whether `since` (invitation accepted, or first made a manager) is inside the
 * window. A missing start reads as "not new", so people who predate
 * invitations see nothing.
 */
export function inFirstRun(since: Date | null, now: Date = new Date()): boolean {
  if (!since) return false;
  const age = now.getTime() - since.getTime();
  return age >= 0 && age < FIRST_RUN_MS;
}

export type HintSurface = 'employeeHome' | 'employeeAttendance' | 'managerToday' | 'period';

export type HintKey = 'hintClockIn' | 'hintShifts' | 'hintToday' | 'hintPeriodDraft' | 'hintPeriodPublished';

export type HintFacts = {
  firstRun: boolean;
  tipsOff: boolean;
  /** The Clock in primary is on screen (not Clock out). */
  clockInShowing?: boolean;
  timeEntries?: number;
  hasShifts?: boolean;
  swapRequested?: boolean;
  /** The manager has decided a leave or swap request. */
  decided?: boolean;
  /** A period of the manager's locations was published after their promotion. */
  publishedSincePromotion?: boolean;
  periodStatus?: string;
};

/** At most one tip per screen, first match wins. */
export function pickHint(surface: HintSurface, facts: HintFacts): HintKey | null {
  if (!facts.firstRun || facts.tipsOff) return null;
  const clockIn = facts.clockInShowing && !facts.timeEntries;
  switch (surface) {
    case 'employeeHome':
      if (clockIn) return 'hintClockIn';
      return facts.hasShifts && !facts.swapRequested ? 'hintShifts' : null;
    case 'employeeAttendance':
      return clockIn ? 'hintClockIn' : null;
    case 'managerToday':
      return facts.decided || facts.publishedSincePromotion ? null : 'hintToday';
    case 'period':
      if (facts.publishedSincePromotion) return null;
      if (facts.periodStatus === 'published') return 'hintPeriodPublished';
      return facts.periodStatus === 'draft' || facts.periodStatus === 'idle' ? 'hintPeriodDraft' : null;
  }
}
