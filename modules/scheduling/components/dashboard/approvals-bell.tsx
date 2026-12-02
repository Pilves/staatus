import { useId, type ReactNode } from 'react';
import { pageRequest } from '@/lib/auth/page-request';
import { getLocale, getTranslations } from 'next-intl/server';
import { Bell } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { LoadError } from '@/components/kit/load-error';
import { InboxList } from '@/components/notifications/inbox-list';
import { MarkRead } from '@/components/notifications/mark-read';
import { employeeAccess } from '@/lib/auth/employee-access';
import { pageRead } from '@/lib/http/page-read';
import { listStaffNotifications } from '@/lib/notifications/inbox';
import { LeaveRows, readPendingRequests, SwapRows } from './pending-requests';
import { RequestsPanel } from './requests-panel';

function BellSection({ title, className, children }: { title: string; className: string; children: ReactNode }) {
  const id = useId();
  return <section aria-labelledby={id} className={className}>
    <h3 id={id} className="text-sm font-medium text-zinc-700 dark:text-zinc-300">{title}</h3>
    {children}
  </section>;
}

/**
 * Reuse the decision queue's scoped reads, excluding requests this person
 * cannot decide, then the person's own updates (§3.7): what
 * happened without them, such as a shift taken automatically or an
 * attendance alert. The badge counts both; opening the panel marks the shown
 * updates read.
 */
export async function ApprovalsBell() {
  const request = await pageRequest();
  const [pending, [updatesRead, portalRead], t, dashboard, day, notifications, rules, locale, leave] = await Promise.all([
    readPendingRequests(), Promise.allSettled([listStaffNotifications(request), employeeAccess(request)]),
    getTranslations('ApprovalsBell'), getTranslations('ManagerDashboard'), getTranslations('ManagerDay'),
    getTranslations('EmployeeNotifications'), getTranslations('OwnerSwaps'), getLocale(), getTranslations('OwnerLeave'),
  ]);
  const visible = {
    ...pending,
    leave: pending.leave?.filter(request => request.canDecide) ?? null,
    swaps: pending.swaps?.filter(request => request.canDecide) ?? null,
  };
  // Requests this manager cannot decide remain live status, not notification
  // rows: there is no read timestamp to mark and no new delivery is created.
  const waiting = {
    ...pending,
    leave: pending.leave?.filter(request => !request.canDecide) ?? null,
    swaps: pending.swaps?.filter(request => !request.canDecide) ?? null,
  };
  const count = (visible.leave?.length ?? 0) + (visible.swaps?.length ?? 0);
  const waitingCount = (waiting.leave?.length ?? 0) + (waiting.swaps?.length ?? 0);
  const failed = !visible.leave || !visible.swaps;
  // A failed read is logged and drops only the updates, never the approvals above them.
  const updatesPage = pageRead(updatesRead);
  const updates = 'ok' in updatesPage ? updatesPage.ok : null;
  // Whether `/employee` would let them in, as the shell's view switch asks: without it no update links there.
  const portal = portalRead.status === 'fulfilled' && !('error' in portalRead.value);
  const unread = updates?.items.filter(item => !item.read).map(item => item.id) ?? [];
  return <RequestsPanel label={unread.length > 0 ? t('labelUpdates', { count, unread: unread.length }) : t('label', { count })}
    title={t('title', { count })} closeLabel={day('close')} decisionLabel={leave('decided')} pendingCount={count + unread.length}
    iconOnly trigger={<Bell size={22} {...icon} />}
    whenOpen={unread.length > 0 && <MarkRead unread={unread.length} ids={unread} path="/api/owner/notifications/read" />}
    className="relative inline-flex size-11 items-center justify-center rounded-full text-zinc-700 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:text-zinc-300 dark:hover:bg-zinc-800">
    <BellSection title={t('decisions')} className="mt-4">
      {count === 0 && !failed && <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{dashboard('nothingNeedsYou')}</p>}
      <LeaveRows pending={visible} />
      <SwapRows pending={visible} showLocation />
    </BellSection>
    <BellSection title={t('updates')} className="mt-6 border-t border-zinc-200 pt-4 dark:border-zinc-800">
      {waitingCount > 0 && <>
        <LeaveRows pending={{ ...waiting, leave: waiting.leave ?? [] }} />
        <SwapRows pending={{ ...waiting, swaps: waiting.swaps ?? [] }} showLocation />
      </>}
      {!updates
        ? <LoadError message={t('updatesError')} reload={dashboard('reload')} path="" />
        : updates.items.length === 0 && waitingCount === 0
          ? <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('noUpdates')}</p>
          : updates.items.length > 0 && <InboxList items={updates.items} t={notifications} rules={rules} locale={locale} timeZone={updates.timeZone} now={new Date()} staff portal={portal} className="-mx-3" />}
    </BellSection>
  </RequestsPanel>;
}
