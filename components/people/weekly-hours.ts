import type { HoursBasis } from '@/lib/people/hours-basis';

type Hours = { minWeeklyHours: number | null; maxWeeklyHours: number | null };
type Key = 'hoursRange' | 'hoursMin' | 'hoursMax' | 'hoursRangeMonth' | 'hoursMinMonth' | 'hoursMaxMonth';
type T = (key: Key, values: Record<string, number>) => string;

/** A person's contracted hours as one phrase in the business's basis (ADR 0045), or null when none are set. */
export function weeklyHours(t: T, { minWeeklyHours: min, maxWeeklyHours: max }: Hours, basis: HoursBasis) {
  const suffix = basis === 'month' ? 'Month' : '';
  if (min !== null && max !== null) return t(`hoursRange${suffix}`, { min, max });
  if (min !== null) return t(`hoursMin${suffix}`, { min });
  return max !== null ? t(`hoursMax${suffix}`, { max }) : null;
}
