'use client';

import { useLocale } from 'next-intl';

// Building a date formatter costs far more than using one, and the grid labels
// every cell on each render, so each locale and shape is built once.
const dateFormats = new Map<string, Intl.DateTimeFormat>();
function dateFormat(locale: string, options: Intl.DateTimeFormatOptions) {
  const key = `${locale}:${JSON.stringify(options)}`;
  let formatter = dateFormats.get(key);
  if (!formatter) dateFormats.set(key, formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }));
  return formatter;
}

export function useCalendarDates() {
  const locale = useLocale();
  const format = (
    day: string,
    opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' },
  ) =>
    dateFormat(locale, opts).format(
      new Date(day + 'T12:00Z'),
    );
  const periodLabel = (p: { startDate: string; endDate: string }) =>
    p.startDate === p.endDate ? format(p.startDate, { day: 'numeric', month: 'short', year: 'numeric' }) :
    `${format(p.startDate, { day: 'numeric', month: 'short', year: 'numeric' })} – ${format(p.endDate, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return { format, periodLabel };
}
