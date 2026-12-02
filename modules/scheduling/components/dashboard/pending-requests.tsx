import { pageRequest } from '@/lib/auth/page-request';
import { getLocale, getTranslations } from 'next-intl/server';
import { WarningCircle } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { LoadError } from '@/components/kit/load-error';
import { LeaveDecision } from '@/modules/scheduling/components/owner/leave-decision';
import { SwapDecision } from '@/modules/scheduling/components/owner/swap-decision';
import { QueueKeys } from '@/modules/scheduling/components/dashboard/queue-keys';
import { QueueRow } from '@/modules/scheduling/components/dashboard/requests-panel';
import { getLeaveOverlaps } from '@/modules/scheduling/server/dashboard';
import { calendarHref } from '@/modules/scheduling/server/coverage-view';
import { listLeaveRequests } from '@/modules/scheduling/server/leave';
import { listScopedEmployeeNames } from '@/lib/people/roster';
import { pageRead } from '@/lib/http/page-read';
import { listSwapApprovals } from '@/modules/scheduling/server/swaps';
import { dayFormat, formatDateRange, timeFormat } from '@/lib/i18n/dates';

/**
 * The two decision queues at the top of Today's "Needs you"
 * (the project documentation §3.9): pending leave, with the published
 * shifts it would take the person away from, then swaps and claims with every
 * rule the taker would break.
 *
 * It reads for itself rather than through `getManagerDashboard`, because the
 * queues are exactly `listLeaveRequests` and `listSwapApprovals`, and a second
 * copy of them would be a second set of rules about what a manager may decide.
 * Every read is `tenantStaffAccess`, so a location manager gets the queue of
 * their own locations.
 *
 * `null` for a queue means its read failed: the other queue is still worth
 * acting on, so one failure does not take the section down.
 */
export async function readPendingRequests() {
  const request = await pageRequest();
  const [leaveSettled, swapSettled, employeeSettled] = await Promise.allSettled([
    listLeaveRequests(request),
    listSwapApprovals(request),
    listScopedEmployeeNames(request),
  ]);
  const leaveRead = pageRead(leaveSettled, { moduleId: 'scheduling' });
  const swapRead = pageRead(swapSettled, { moduleId: 'scheduling' });
  const employeeRead = pageRead(employeeSettled);
  const leave = 'ok' in leaveRead ? leaveRead.ok.requests.filter((record) => record.status === 'pending') : null;
  // A successful empty result is distinct from an unavailable coverage read.
  const overlapRead = leave?.length ? pageRead((await Promise.allSettled([getLeaveOverlaps(request, leave)]))[0], { moduleId: 'scheduling' }) : null;
  return {
    leave,
    swaps: 'ok' in swapRead ? swapRead.ok.requests : null,
    names: 'ok' in employeeRead ? new Map(employeeRead.ok.employees.map((person) => [person.id, person.name])) : null,
    overlaps: overlapRead && 'ok' in overlapRead ? overlapRead.ok.overlaps : null,
    coverageDenied: !!overlapRead && 'denied' in overlapRead,
    timeZone: 'ok' in swapRead ? swapRead.ok.timeZone : 'UTC',
  };
}

export type PendingRequests = Awaited<ReturnType<typeof readPendingRequests>>;

const rowClass = 'flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3';
const metaClass = 'flex flex-wrap items-center gap-x-2 text-sm leading-6 text-zinc-600 dark:text-zinc-400';
const timeClass = 'font-mono tabular-nums whitespace-nowrap';
// A group inside "Needs you" (leave, swaps, gaps): its own count heading, so a
// mixed queue past a handful of items chunks by type instead of one run-on list.
const groupWrapClass = 'mt-4 first:mt-0';
const groupHeadingClass = 'mb-1 text-sm font-medium text-zinc-700 dark:text-zinc-300';

/** Leave rows for the "Needs you" list's leave group, or its retry state. */
export async function LeaveRows({ pending, home = false }: { pending: PendingRequests; home?: boolean }) {
  const t = await getTranslations('ManagerDashboard');
  const leaveCopy = await getTranslations('OwnerLeave');
  const locale = await getLocale();
  const { leave, names, overlaps } = pending;
  if (!leave) return <div className={groupWrapClass}><LoadError message={t('requestsError')} reload={t('reload')} path="" /></div>;
  if (leave.length === 0) return null;

  const date = dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const range = (start: string, end: string) => formatDateRange(locale, start, end);

  return (
    <div className={groupWrapClass}>
      <h3 className={groupHeadingClass}>{t('leaveGroup', { count: leave.length })}</h3>
      <QueueKeys className="divide-y divide-zinc-200 dark:divide-zinc-800">
        {leave.map((record) => {
          const name = names?.get(record.employeeId)?.trim() || null;
          const checked = !!overlaps && Object.hasOwn(overlaps, record.id) && Array.isArray(overlaps[record.id]);
          const shifts = checked ? overlaps![record.id] : [];
          return (
            <QueueRow key={record.id} id={`leave:${record.id}`} className={rowClass}>
              <div className="min-w-0 flex-1 basis-60">
                <p className="text-base leading-7 [overflow-wrap:anywhere]">
                  {name ?? t('nameUnavailable')} · {leaveCopy(`type_${record.type}`)} {range(record.startDate, record.endDate)}
                </p>
                {record.note && <p className="mt-1 whitespace-pre-wrap text-sm leading-6 [overflow-wrap:anywhere]">{record.note}</p>}
                {name && shifts.length > 0 && (
                  <p className="mt-1 flex items-start gap-1.5 text-sm leading-6 text-amber-900 dark:text-amber-200">
                    <WarningCircle size={16} {...icon} className="mt-1 shrink-0" />
                    <span>
                      {t('leaveOverlap', {
                        name,
                        count: shifts.length,
                        shifts: shifts.map((shift) => `${date.format(new Date(`${shift.date}T00:00:00Z`))} ${shift.startTime}–${shift.endTime} ${shift.roleName}`).join(', '),
                      })}
                    </span>
                  </p>
                )}
              </div>
              {!name ? <div data-approval-error><LoadError message={t('nameUnavailableHelp')} reload={t('retry')} path="" /></div> : !record.canDecide ? <p className={metaClass}>{t('selfDecision')}</p> : <>
                {!checked && <div data-approval-error><LoadError message={t('coverageUnavailable')} reload={t('retry')} path="" /></div>}
                {!pending.coverageDenied && <LeaveDecision leaveRequestId={record.id} canApprove={checked} context={`${name} · ${leaveCopy(`type_${record.type}`)} · ${range(record.startDate, record.endDate)}`} cover={shifts.length > 0 ? {
                count: shifts.length,
                day: date.format(new Date(`${shifts[0].date}T00:00:00Z`)),
                href: calendarHref({ view: 'month', date: shifts[0].date, venues: [...new Set(shifts.map((shift) => shift.locationId))], home }),
              } : undefined} />}
              </>}
            </QueueRow>
          );
        })}
      </QueueKeys>
    </div>
  );
}

/** Swap rows for the "Needs you" list's swap group, or its retry state. */
export async function SwapRows({ pending, showLocation }: { pending: PendingRequests; showLocation: boolean }) {
  const t = await getTranslations('ManagerDashboard');
  const swapCopy = await getTranslations('OwnerSwaps');
  const locale = await getLocale();
  const { swaps, timeZone } = pending;
  if (!swaps) return <div className={groupWrapClass}><LoadError message={t('requestsError')} reload={t('reload')} path="" /></div>;
  if (swaps.length === 0) return null;

  const day = dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone });
  const time = timeFormat(locale, timeZone);

  return (
    <div className={groupWrapClass}>
      <h3 className={groupHeadingClass}>{t('swapGroup', { count: swaps.length })}</h3>
      <QueueKeys className="divide-y divide-zinc-200 dark:divide-zinc-800">
        {swaps.map((swap) => (
          <QueueRow key={swap.id} id={`swap:${swap.id}`} className={rowClass}>
            <div className="min-w-0 flex-1 basis-60">
              <p className="text-base leading-7 [overflow-wrap:anywhere]">
                {swap.kind === 'claim' ? t('claim', { name: swap.fromName }) : `${swap.fromName} → ${swap.toName ?? ''}`}
              </p>
              <p className={`mt-1 ${metaClass}`}>
                <span className={timeClass}>{day.format(new Date(swap.startsAt))} {time.format(new Date(swap.startsAt))}–{time.format(new Date(swap.endsAt))}</span>
                <span>{swap.roleName}</span>
                {showLocation && <span>{swap.locationName}</span>}
              </p>
              {swap.note && <p className="mt-1 max-w-prose text-sm leading-6 [overflow-wrap:anywhere]">{swap.note}</p>}
              {swap.warnings.map((warning) => (
                <p key={warning} className="mt-1 flex items-start gap-1.5 text-sm leading-6 text-amber-900 dark:text-amber-200">
                  <WarningCircle size={16} {...icon} className="mt-1 shrink-0" />
                  {swapCopy(`warning_${warning}`)}
                </p>
              ))}
            </div>
            {!swap.canDecide ? <p className={metaClass}>{t('selfDecision')}</p> : <SwapDecision swapId={swap.id} context={`${swap.fromName} · ${day.format(new Date(swap.startsAt))} ${time.format(new Date(swap.startsAt))}–${time.format(new Date(swap.endsAt))} · ${swap.roleName}${showLocation ? ` · ${swap.locationName}` : ''}`} />}
          </QueueRow>
        ))}
      </QueueKeys>
    </div>
  );
}
