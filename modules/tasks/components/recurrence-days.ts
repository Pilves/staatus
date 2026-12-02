import { dayFormat } from '@/lib/i18n/dates';

export { addDays } from '@/lib/dates';

// Plain helpers shared by the recurrences page (server) and its form (client);
// kept out of the `'use client'` module, whose exports a server page cannot call.

export const ALL_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];

/** An ISO weekday's name in the locale; 2024-01-01 was a Monday. */
export function weekdayName(locale: string, weekday: number, style: 'long' | 'short') {
  return dayFormat(locale, { weekday: style, timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, weekday)));
}
