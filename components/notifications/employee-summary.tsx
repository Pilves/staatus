import { getTranslations } from 'next-intl/server';
import { readEmployeeNotificationSettings } from '@/lib/notifications/owner-employee';
import { moduleAvailable } from '@/lib/modules/availability';
import { notificationCategories } from '@/lib/notifications/preferences';
import type { OwnerRequest } from '@/lib/auth/owner-access';

/** No forms or device details: preferences are changed by the employee on Me. */
export async function EmployeeNotificationSummary({ request, employeeId }: { request: OwnerRequest; employeeId: string }) {
  const result = await readEmployeeNotificationSettings(request, employeeId).catch(() => null);
  if (result && 'error' in result) return null;
  const t = await getTranslations('OwnerEmployeeNotifications');
  const labels = await getTranslations('Notifications');
  return <section aria-labelledby="person-notifications" className="mt-10 border-t border-zinc-300 pt-6 dark:border-zinc-700">
    <h2 id="person-notifications" className="text-xl font-medium">{labels('title')}</h2>
    {!result ? <p className="mt-3 text-sm" role="alert">{t('unavailable')}</p>
      : !result.settings ? <p className="mt-3 text-sm">{t('noLogin')}</p> : <>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{t('description')}</p>
        <dl className="mt-4 space-y-2 text-sm">
          {(['email', 'telegram', 'push'] as const).map(channel => <div key={channel} className="flex flex-wrap gap-x-3">
            <dt className="font-medium">{labels(channel)}</dt><dd>{t(result.settings!.connected[channel] ? 'connected' : 'notConnected')}</dd>
          </div>)}
        </dl>
        {/* A category and its channels on one line, the way Details lists facts. */}
        <dl className="mt-6 space-y-1 text-sm [&>div]:grid [&>div]:grid-cols-[minmax(0,1fr)_auto] [&>div]:gap-x-4">
          {notificationCategories.filter(category => category !== 'tasks' || moduleAvailable('tasks')).map(category => <div key={category}>
            <dt className="font-medium">{labels(`category_${category}`)}</dt>
            <dd>{result.settings!.preferences[category].map(channel => labels(channel)).join(', ') || labels('web')}</dd>
          </div>)}
          <div><dt className="font-medium">{t('reminderLead')}</dt>
            <dd>{result.settings.shiftReminderMinutes === null ? labels('reminderOff') : labels(`reminder_${result.settings.shiftReminderMinutes}`)}</dd>
          </div>
        </dl>
      </>}
  </section>;
}
