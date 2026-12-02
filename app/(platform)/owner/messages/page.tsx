import { pageRequest } from '@/lib/auth/page-request';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { LoadError } from '@/components/kit/load-error';
import { pageRead } from '@/lib/http/page-read';
import { formatDateRange, formatMoment, relativeStart } from '@/lib/i18n/dates';
import { CancelMessage, MessageForm } from '@/modules/scheduling/components/owner/message-form';
import { readMessagesPage, type MessageSummary } from '@/modules/scheduling/server/messages';

export async function generateMetadata() {
  const t = await getTranslations('OwnerMessages');
  return { title: t('pageTitle') };
}

const path = '/owner/messages';
const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** Message the team: one form, the sends still waiting (a monthly series by its next send), the last twenty sent. */
export default async function OwnerMessagesPage() {
  const t = await getTranslations('OwnerMessages');
  const locale = await getLocale();
  const request = await pageRequest();
  const [settled] = await Promise.allSettled([readMessagesPage(request)]);
  const read = pageRead(settled, { moduleId: 'scheduling' });
  if ('denied' in read) return <AccessDenied />;
  const page = 'ok' in read ? read.ok : null;
  const now = new Date();
  const timeZone = page?.timeZone ?? 'UTC';
  const audienceName = (message: MessageSummary) => message.audience.kind === 'all' ? t('everyone')
    : message.audienceName === null ? t('removedAudience')
      : t(message.audience.kind === 'location' ? 'atLocation' : 'inRole', { name: message.audienceName });
  const preset = page?.nextPeriod
    ? t('daysOffText', { range: formatDateRange(locale, page.nextPeriod.startDate, page.nextPeriod.endDate) })
    : t('daysOffTextNoDates');

  return (
    <main>
      <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
      {!page ? <LoadError message={t('loadError')} reload={t('reload')} path={path} /> : (
        <>
          <section aria-labelledby="message-compose" className="mt-8">
            <h2 id="message-compose" className="sr-only">{t('compose')}</h2>
            <MessageForm locations={page.locations} roles={page.roles} preset={preset} today={new Intl.DateTimeFormat('en-CA', { timeZone }).format(now)} />
          </section>

          <section aria-labelledby="message-scheduled" className="mt-12">
            <h2 id="message-scheduled" className="text-xl font-medium">{t('scheduledTitle')}</h2>
            {page.scheduled.length === 0 ? <p className="mt-3 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('scheduledNone')}</p> : (
              <ul className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
                {page.scheduled.map((message) => {
                  const at = new Date(message.sendAt);
                  return (
                    <li key={message.id} className="flex flex-wrap items-start justify-between gap-3 py-4">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">{audienceName(message)} · {formatMoment(locale, at, timeZone)}
                          <span className="ml-2 font-normal text-zinc-600 dark:text-zinc-400">{relativeStart(locale, at, now, timeZone) ?? t('dueNow')}</span>
                        </p>
                        {message.repeat && <p className="mt-1 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('repeatsMonthly', { day: message.repeat.day, time: clock(message.repeat.minute) })}</p>}
                        <p className="mt-1 whitespace-pre-line text-base leading-7">{message.text}</p>
                      </div>
                      <CancelMessage messageId={message.id} name={message.text.slice(0, 40)} repeating={message.repeat !== null} />
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section aria-labelledby="message-sent" className="mt-12">
            <h2 id="message-sent" className="text-xl font-medium">{t('sentTitle')}</h2>
            {page.sent.length === 0 ? <p className="mt-3 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('sentNone')}</p> : (
              <ul className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
                {page.sent.map((message) => (
                  <li key={message.id} className="py-4">
                    <p className="text-sm font-medium">{audienceName(message)} · {formatMoment(locale, new Date(message.sentAt ?? message.sendAt), timeZone)}
                      <span className="ml-2 font-normal text-zinc-600 dark:text-zinc-400">{t('recipients', { count: message.recipientCount ?? 0 })}</span>
                    </p>
                    <p className="mt-1 whitespace-pre-line text-base leading-7">{message.text}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  );
}
