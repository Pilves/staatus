import { getTranslations } from 'next-intl/server';
import { CalendarBlank } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { buttonClass, secondaryButtonClass } from '@/components/kit/form-styles';
import { showCalendarCard, type CalendarPrompt } from '../../server/calendar/prompt';

/**
 * The Overview's Connect Google Calendar card (§3.5). Both actions are plain
 * form posts, so they work before hydration: Connect starts the same OAuth
 * flow as Settings, Not now remembers the choice for the business.
 */
export async function CalendarPromptCard({ prompt }: { prompt: CalendarPrompt | null }) {
  if (!showCalendarCard(prompt)) return null;
  const t = await getTranslations('CalendarPrompt');
  const reconnect = prompt.status === 'reconnect_required';
  return (
    <section aria-labelledby="calendar-prompt-title" className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-lg border border-zinc-300 p-4 dark:border-zinc-700">
      <div className="flex min-w-0 flex-[1_1_16rem] gap-3">
        <CalendarBlank size={20} {...icon} className="mt-0.5 shrink-0" />
        <div className="min-w-0">
          <h2 id="calendar-prompt-title" className="text-base font-medium">{t(reconnect ? 'reconnectTitle' : 'title')}</h2>
          <p className="max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t(reconnect ? 'reconnectBody' : 'body')}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <form action="/api/owner/calendar/connect" method="post"><button className={buttonClass}>{t(reconnect ? 'reconnect' : 'connect')}</button></form>
        {!reconnect && <form action="/api/owner/calendar/dismiss" method="post"><button className={secondaryButtonClass}>{t('notNow')}</button></form>}
      </div>
    </section>
  );
}
