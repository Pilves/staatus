import { employeeExchangeHref } from '@/lib/http/employee-exchange';
import Link from 'next/link';
import type { getTranslations } from 'next-intl/server';
import { AirplaneTilt, ArrowsLeftRight, CalendarCheck, CalendarX, ChatText, Clock, UserFocus, WarningCircle } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { relativeAge } from '@/components/notifications/age';
import { isNewNotification } from '@/components/notifications/new';
import { isAttendanceAlert, type InboxItem } from '@/lib/notifications/inbox';
import { dayFormat } from '@/lib/i18n/dates';

/** The kind of event, as a glyph beside the title; the title still names it (§4.3). */
function Glyph({ event }: { event: InboxItem['event'] }) {
  const Icon = event === 'schedule_cancelled' ? CalendarX
    : event.startsWith('schedule_') ? CalendarCheck
      : event === 'shift_reminder' || event === 'clock_in_reminder' || event === 'clock_out_reminder' ? Clock
        : isAttendanceAlert(event) ? UserFocus
        : event === 'manager_message' ? ChatText
        : event.startsWith('leave_') ? AirplaneTilt
          : ArrowsLeftRight;
  return (
    <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
      <Icon size={20} {...icon} />
    </span>
  );
}

/**
 * Where each notification is acted on or read in full. A closed swap left the
 * Swaps page with its shift, so it points at the schedule that replaced it. A
 * new leave request reaches only owners and managers, whose queue is the
 * dashboard's pending requests; an attendance alert opens its row on that
 * attendance day. In the owner and manager bell (`staff`),
 * a manager's copy of a swap (an automatic approval, a withdrawn request)
 * opens its shift on the schedule, where they act on it, or the schedule when
 * the shift is gone; someone `/employee` would not let in (`portal` false)
 * is sent there for everything else too, never into the portal.
 */
function destination(
  { event, attendance, shiftId, shiftPeriodId, taken }: Pick<InboxItem, 'event' | 'attendance' | 'shiftId' | 'shiftPeriodId' | 'taken'>,
  staff: boolean,
  portal: boolean,
) {
  if (attendance) {
    const { date, locationId, employeeId } = attendance;
    return `/owner/attendance?${new URLSearchParams({ date, locationId, row: `${employeeId}.${locationId}` })}`;
  }
  // An answer to an ask to cover opens its shift, where the manager confirms or asks someone else.
  if (staff && (taken || event === 'swap_withdrawn' || event === 'cover_accepted' || event === 'cover_declined')) return shiftId && shiftPeriodId ? `/owner/periods/${shiftPeriodId}?shift=${shiftId}` : '/owner/periods';
  if (!portal) return '/owner/periods';
  if (event === 'leave_requested') return '/manager';
  if (event === 'manager_message') return '/employee/notifications';
  if (event === 'clock_in_reminder' || event === 'clock_out_reminder') return '/employee/attendance';
  if (event.startsWith('leave_')) return '/employee/leave';
  // The person asked answers on their home.
  if (event.startsWith('cover_')) return '/employee#cover-requests';
  // A request a new version closed, or a shift given to them (ADR 0058), leaves
  // nothing of theirs on Swaps; their calendar shows the outcome.
  if (event.startsWith('swap_') && event !== 'swap_closed' && event !== 'swap_assigned') return employeeExchangeHref();
  return '/employee/calendar?view=personal';
}

/**
 * The history rows, newest first, as the employee notifications page and the
 * owner and manager bell both show them (§3.7): unread and recently read rows
 * keep the accent tint, a dot and a bold title for ten minutes after their
 * first view. `filled` marks an open shift someone has since taken. `rules`
 * words the rules an automatic claim broke as the approval queue does (ADR
 * 0064); only the staff bell's items carry any.
 */
export function InboxList({ items, t, rules, locale, timeZone, now, staff = false, portal = true, filled = () => false, className = '' }: {
  items: InboxItem[];
  t: Awaited<ReturnType<typeof getTranslations<'EmployeeNotifications'>>>;
  rules?: Awaited<ReturnType<typeof getTranslations<'OwnerSwaps'>>>;
  locale: string;
  /** The tenant's: when a row arrived is read in it, never in the server's zone. */
  timeZone: string;
  now: Date;
  staff?: boolean;
  /** Whether the reader can open `/employee`; the portal's own page always can. */
  portal?: boolean;
  filled?: (item: InboxItem) => boolean;
  className?: string;
}) {
  // The period is a range of local dates, not an instant: format it in UTC so
  // the server's own zone cannot move it a day.
  const day = dayFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
  // When it was sent is an instant, read in the tenant's zone: an age while it
  // is fresh, the date once it is not; the full timestamp is the row's title.
  const when = dayFormat(locale, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
  const date = (value: string) => (value ? day.format(new Date(`${value}T00:00:00Z`)) : '');
  // A swap names one day; "October 14 – October 14" would read as a range.
  const dates = (item: InboxItem) => item.startDate === item.endDate
    ? date(item.startDate)
    : t('range', { from: date(item.startDate), to: date(item.endDate) });
  // A manager's copy of an automatic approval says what happened, not "Swap approved".
  const title = (item: InboxItem) => item.taken ? t(item.taken.offer ? 'event_offer_taken' : 'event_claim_taken') : t(`event_${item.event}`);

  return (
    <ul className={`${className} divide-y divide-zinc-200 dark:divide-zinc-800`}>
      {items.map((item) => {
        const isNew = isNewNotification(item.readAt, now);
        return <li key={item.id} className={`flex min-h-18 items-start gap-3 px-3 py-3 ${isNew ? 'bg-accent/10' : ''}`}>
          <Glyph event={item.event} />
          <div className="min-w-0 flex-1">
            <p className={`flex flex-wrap items-center gap-x-2 text-base ${isNew ? 'font-semibold' : 'font-medium'}`}>
              {isNew && <span className="sr-only">{t(item.read ? 'new' : 'unread')}: </span>}
              {filled(item)
                ? <span className="inline-flex min-h-11 items-center">{title(item)} <span className="ml-2 font-normal text-zinc-600 dark:text-zinc-400">{t('filled')}</span></span>
                : (
                  <Link href={destination(item, staff, portal)} className="inline-flex min-h-11 touch-manipulation items-center [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
                    {title(item)}
                  </Link>
                )}
            </p>
            <p className="text-sm whitespace-pre-line text-zinc-600 dark:text-zinc-400">
              {item.text || [item.attendance?.name ?? item.taken?.name ?? item.person, item.locationName, dates(item)].filter(Boolean).join(' · ')}
            </p>
            {rules && item.taken?.warnings.map((rule) => (
              <p key={rule} className="mt-1 flex items-start gap-1.5 text-sm leading-6 text-amber-900 dark:text-amber-200">
                <WarningCircle size={16} {...icon} className="mt-1 shrink-0" />
                {rules(`warning_${rule}`)}
              </p>
            ))}
            {item.failed && (
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{t('notDelivered')}</p>
            )}
          </div>
          <p className="flex min-h-11 shrink-0 items-center gap-2 text-xs text-zinc-600 tabular-nums dark:text-zinc-400" title={when.format(new Date(item.createdAt))}>
            <span className="sr-only">{t('ageLabel')}: </span>
            {relativeAge(locale, new Date(item.createdAt), now, timeZone)}
            {isNew && <span aria-hidden className="size-2 rounded-full bg-accent" />}
          </p>
        </li>;
      })}
    </ul>
  );
}
