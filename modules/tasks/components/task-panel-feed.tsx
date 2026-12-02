import { useLocale, useTranslations } from 'next-intl';
import { dayFormat, formatMoment } from '@/lib/i18n/dates';
import type { EventView } from '../server/events';

/**
 * The task's one feed (§3d.2 "Task event"), oldest first: comments with their
 * text, and a line per change naming who and what. Title, notes and checklist
 * changes say only that they happened; the feed never holds that text.
 * Not a client module of its own: the staff panel renders it in the browser,
 * the employee's task page on the server, which then sends no copy for it.
 */
export function TaskFeed({ events, timeZone }: { events: EventView[]; timeZone: string }) {
  const t = useTranslations('OwnerTasks.panel.feed');
  const locale = useLocale();
  const day = dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const due = (value: unknown) => {
    const { dueOn, dueTime } = value as { dueOn: string; dueTime: string | null };
    const date = day.format(new Date(`${dueOn}T00:00:00Z`));
    return dueTime ? `${date} ${dueTime}` : date;
  };

  const action = (event: EventView) => {
    switch (event.field) {
      case 'assignee':
        return event.after === null
          ? t('unassigned', { name: event.beforeLabel ?? t('aPerson') })
          : t('assigned', { name: event.afterLabel ?? t('aPerson') });
      case 'due':
        return event.after === null ? t('dueCleared') : t('dueSet', { due: due(event.after) });
      case 'section':
        return t('section', { section: event.afterLabel ?? t('aSection') });
      case 'completed':
        return t(event.after === true ? 'completed' : 'reopened');
      case 'attachment':
        return event.after === null
          ? t('detached', { name: event.beforeLabel ?? t('aFile') })
          : t('attached', { name: event.afterLabel ?? t('aFile') });
      case 'title':
      case 'notes':
      case 'checklist':
      case 'created':
        return t(event.field);
      default:
        return '';
    }
  };

  return (
    <ol className="mt-3 space-y-3">
      {events.map((event) => {
        const actor = event.actorName ?? (event.actorUserId === null ? t('system') : t('someone'));
        const when = (
          <time dateTime={event.createdAt} className="text-xs whitespace-nowrap text-zinc-600 dark:text-zinc-400">
            {formatMoment(locale, new Date(event.createdAt), timeZone)}
          </time>
        );
        return event.kind === 'comment' ? (
          <li key={event.id} data-event-kind="comment" className="rounded-md border border-zinc-300 px-3 py-2 dark:border-zinc-700">
            <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
              <span className="font-medium [overflow-wrap:anywhere]">{actor}</span>
              {when}
            </p>
            <p className="mt-1 text-sm leading-6 whitespace-pre-line [overflow-wrap:anywhere]">{event.body}</p>
          </li>
        ) : (
          <li key={event.id} data-event-kind="change" className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">
            <span className="font-medium text-zinc-950 [overflow-wrap:anywhere] dark:text-zinc-50">{actor}</span>{' '}
            <span className="[overflow-wrap:anywhere]">{action(event)}</span>{' '}
            {when}
          </li>
        );
      })}
    </ol>
  );
}
