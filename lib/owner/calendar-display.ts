// Pure: the settings form (a client component) imports the values from here.

/**
 * How a calendar cell names a shift: its times, or only the person,
 * either as an all-day item or in the shift's own time slot. The owner's
 * choice is stored on the business; it only means something while the
 * business has one location, because with several the place and the hours are
 * what tells two shifts apart.
 */
export const CALENDAR_DISPLAYS = ['times', 'names_all_day', 'names_in_slots'] as const;
export type CalendarDisplay = (typeof CALENDAR_DISPLAYS)[number];

export const isCalendarDisplay = (value: unknown): value is CalendarDisplay =>
  typeof value === 'string' && (CALENDAR_DISPLAYS as readonly string[]).includes(value);

/** The stored choice, or `times` once a second location exists (the choice is kept for if it is removed). */
export const effectiveCalendarDisplay = (stored: string, locationCount: number): CalendarDisplay =>
  locationCount === 1 && isCalendarDisplay(stored) ? stored : 'times';
