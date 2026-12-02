import { requireEmployeeWelcome } from '@/lib/notifications/welcome-page';
import { pageRequest } from '@/lib/auth/page-request';
import { notFound, redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Bell } from '@phosphor-icons/react/dist/ssr';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { EmptyState } from '@/components/employee/empty-state';
import { icon } from '@/components/icon';
import { InboxList } from '@/components/notifications/inbox-list';
import { MarkRead } from '@/components/notifications/mark-read';
import { LoadError } from '@/components/kit/load-error';
import type { InboxItem } from '@/lib/notifications/inbox';
import { readMyNotifications } from '@/lib/notifications/inbox-read';
import { employeeOnboarding } from '@/lib/onboarding/facts';
import { readOpenShifts } from '@/modules/scheduling/server/employee-page-read';

export async function generateMetadata() {
  const t = await getTranslations('EmployeeNotifications');
  return { title: t('pageTitle') };
}

export default async function EmployeeNotificationsPage() {
  const request = await pageRequest();
  // Every read goes out with the welcome check. Open shifts are
  // needed only for an open-shift notification, but waiting for the inbox to
  // know would cost a round; the layout reads them on every document anyway.
  // A redirect or denial below leaves these unawaited, so none may reject unhandled.
  const inboxRead = readMyNotifications();
  const onboarding = employeeOnboarding(request);
  const openRead = Promise.allSettled([readOpenShifts()]);
  inboxRead.catch(() => {});
  onboarding.catch(() => {});
  await requireEmployeeWelcome();
  const t = await getTranslations('EmployeeNotifications');
  const locale = await getLocale();

  // Only the read sits in the try: `redirect` and `notFound` signal by
  // throwing, and catching those would swallow the denial path.
  let result: Awaited<typeof inboxRead> | null = null;
  try {
    result = await inboxRead;
  } catch {
    result = null;
  }
  if (result && 'error' in result) {
    if (result.error === 'unauthorized') redirect('/login');
    if (result.error === 'forbidden') return <AccessDenied />;
    notFound();
  }

  const inbox = result && 'items' in result ? result : null;
  // An open shift someone has since taken left the Swaps page, so its
  // notification would lead to an empty page: say so here instead. A failed
  // read keeps every link.
  const [open] = await openRead;
  const openShifts = inbox?.items.some((item) => item.event === 'swap_open_posted') && open.status === 'fulfilled' && 'shifts' in open.value
    ? new Set(open.value.shifts.map((shift) => shift.id)) : null;
  const filled = (item: InboxItem) => item.event === 'swap_open_posted' && openShifts !== null && item.shiftId !== null && !openShifts.has(item.shiftId);
  const firstRun = (await onboarding)?.firstRun;
  const onboard = await getTranslations('Onboarding');
  const timeZone = inbox?.timeZone ?? 'UTC';
  const now = new Date();

  return (
    <main>
      <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
      <p className="mt-3 max-w-prose text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('description')}</p>

      {!inbox
        ? <LoadError message={t('loadError')} reload={t('reload')} path="/employee/notifications" />
        : inbox.items.length === 0
          ? <EmptyState icon={<Bell {...icon} />} text={firstRun ? onboard('notificationsEmpty') : t('empty')} action={{ href: '/employee/preferences?section=notifications', label: t('emptyAction') }} />
          : (
            <>
              <MarkRead unread={inbox.unread} />
              {inbox.items.some((item) => item.pendingLink) && (
                <p className="mt-8 border-l-2 border-accent pl-5 py-1 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('pendingLink')}</p>
              )}
              <InboxList items={inbox.items} t={t} locale={locale} timeZone={timeZone} now={now} filled={filled} className="mt-6" />
            </>
          )}
    </main>
  );
}
