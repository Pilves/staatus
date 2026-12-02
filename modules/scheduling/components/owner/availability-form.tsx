'use client';

import { useId, useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { dayFormat } from '@/lib/i18n/dates';
import { exceptionCount } from './exception-runs';
import { usePanel, usePanelDirty } from '@/components/kit/panel';
import {
  buttonClass, checkboxClass, checkboxLabelClass, fieldClass, helpClass, labelClass, secondaryButtonClass, selectClass, useFormSubmit,
} from '../../../../components/kit/form-kit';

type Kind = 'hard' | 'soft';
type Entry = { id: string; weekday: number; startTime: string; endTime: string; kind: Kind };
type Exception = {
  id: string; exceptionDate: string; isAvailable: boolean;
  startTime: string | null; endTime: string | null; kind: Kind;
};
export type Availability = { id: string; entries: Entry[]; exceptions: Exception[] };

const weekdays = [1, 2, 3, 4, 5, 6, 7];

function Feedback({ error, saved, message, node }: {
  error: string | null; saved: boolean; message: string;
  node: ReturnType<typeof useFormSubmit>['feedback'];
}) {
  if (error) return <p ref={node} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{error}</p>;
  if (saved) return <p ref={node} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{message}</p>;
  return null;
}

/**
 * The one availability editor, in the panel the person page's Change opens:
 * the weekly hours first, date exceptions behind a disclosure. Past dates are
 * left out; they no longer change anything the generator does.
 */
export function AvailabilityForm({ availability, from }: { availability: Availability; from: string }) {
  const t = useTranslations('OwnerAvailability');
  const locale = useLocale();
  const id = useId();
  const [state, setState] = useState(availability);
  const template = useFormSubmit();
  const exceptions = useFormSubmit();
  const [entries, setEntries] = useState<Entry[]>(availability.entries);
  const [days, setDays] = useState<number[]>([]);
  const [window, setWindow] = useState({ startTime: '09:00', endTime: '17:00', kind: 'hard' as Kind });
  const [exception, setException] = useState({
    exceptionDate: '', isAvailable: false, startTime: '', endTime: '', kind: 'hard' as Kind,
  });
  const { close } = usePanel();
  const addingException = !!exception.exceptionDate || exception.isAvailable
    || !!exception.startTime || !!exception.endTime || exception.kind !== 'hard';
  // The time window is a reusable preset; selected days or an exception are
  // unfinished additions. Existing rows save their removals immediately.
  usePanelDirty(days.length > 0 || addingException);
  const endpoint = `/api/owner/employees/${state.id}/availability`;
  const upcoming = state.exceptions.filter((row) => row.exceptionDate >= from);
  const day = (date: string) => dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

  function accept(record: unknown) {
    const next = record as Availability;
    setState(next);
    setEntries(next.entries);
  }

  async function saveTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const added = days.map((weekday) => ({ weekday, ...window }));
    await template.send(endpoint, {
      entries: [...entries, ...added].map(({ weekday, startTime, endTime, kind }) => ({ weekday, startTime, endTime, kind })),
    }, 'availability', (record) => {
      accept(record);
      setDays([]);
      // The weekly hours are the panel's main job; an exception being typed
      // below keeps it open so that work is not thrown away.
      if (!addingException) close();
    });
  }

  async function writeException(body: unknown, reset?: () => void) {
    await exceptions.send(`${endpoint}/exceptions`, body, 'availability', (record) => {
      accept(record);
      reset?.();
    });
  }

  // Commits immediately, same as an exception's Remove: a local-only removal
  // held back for the template's Save button looked identical to every other
  // Remove in the app but silently discarded itself on navigating away.
  async function removeEntry(entryId: string) {
    await template.send(endpoint, {
      entries: entries.filter((row) => row.id !== entryId).map(({ weekday, startTime, endTime, kind }) => ({ weekday, startTime, endTime, kind })),
    }, 'availability', accept);
  }

  const kindSelect = (selectId: string, value: Kind, change: (kind: Kind) => void) => (
    <div className="space-y-2">
      <label htmlFor={selectId} className={labelClass}>{t('kind')}</label>
      <select id={selectId} value={value} className={selectClass} onChange={(event) => change(event.target.value as Kind)}>
        <option value="hard">{t('firm')}</option>
        <option value="soft">{t('preference')}</option>
      </select>
    </div>
  );

  return (
    <div className="space-y-8">
      <form onSubmit={saveTemplate} aria-busy={template.pending} className="space-y-5">
        <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
        <h3 className="text-base font-medium">{t('templateTitle')}</h3>
        <p className={helpClass}>{t('templateHelp')}</p>
        {entries.length > 0 && (
          <ul className="divide-y divide-zinc-300 dark:divide-zinc-700">
            {entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span className="text-base [overflow-wrap:anywhere]">
                  {t('entrySummary', { day: t(`weekday${entry.weekday}`), start: entry.startTime, end: entry.endTime })}
                  {entry.kind === 'soft' && ` ${t('preferenceSuffix')}`}
                </span>
                <button type="button" disabled={template.pending} className={secondaryButtonClass}
                  aria-label={t('removeEntry', { day: t(`weekday${entry.weekday}`), start: entry.startTime })}
                  onClick={() => void removeEntry(entry.id)}>
                  {t('remove')}
                </button>
              </li>
            ))}
          </ul>
        )}
        <fieldset disabled={template.pending} className="space-y-3">
          <legend className="mb-2 text-sm font-medium">{t('addWindow')}</legend>
          <div className="flex flex-wrap gap-x-5">
            {weekdays.map((weekday) => (
              <label key={weekday} className={checkboxLabelClass}>
                <input type="checkbox" checked={days.includes(weekday)} className={checkboxClass}
                  onChange={(event) => { setDays((current) => event.target.checked ? [...current, weekday] : current.filter((value) => value !== weekday)); template.clear(); }} />
                {t(`weekday${weekday}`)}
              </label>
            ))}
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="space-y-2">
              <label htmlFor={`${id}-start`} className={labelClass}>{t('startTime')}</label>
              <input id={`${id}-start`} type="time" required value={window.startTime} className={fieldClass}
                onChange={(event) => { setWindow((current) => ({ ...current, startTime: event.target.value })); template.clear(); }} />
            </div>
            <div className="space-y-2">
              <label htmlFor={`${id}-end`} className={labelClass}>{t('endTime')}</label>
              <input id={`${id}-end`} type="time" required value={window.endTime} className={fieldClass}
                onChange={(event) => { setWindow((current) => ({ ...current, endTime: event.target.value })); template.clear(); }} />
            </div>
          </div>
          {kindSelect(`${id}-kind`, window.kind, (kind) => { setWindow((current) => ({ ...current, kind })); template.clear(); })}
        </fieldset>
        <Feedback error={template.error && t(template.error)} saved={template.saved && !template.pending} message={t('templateSaved')} node={template.feedback} />
        <p role="status" className="sr-only">{template.pending ? t('saving') : ''}</p>
        <button type="submit" disabled={template.pending} aria-busy={template.pending} className={buttonClass}>{t(template.pending ? 'saving' : 'saveTemplate')}</button>
      </form>

      <details className="border-t border-zinc-300 pt-4 dark:border-zinc-700">
        <summary className="inline-flex min-h-11 cursor-pointer touch-manipulation items-center rounded-md text-base font-medium focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
          {t('exceptionsCount', exceptionCount(upcoming))}
        </summary>
        <form aria-busy={exceptions.pending} className="mt-4 space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            void writeException({
              exceptionDate: exception.exceptionDate,
              isAvailable: exception.isAvailable,
              startTime: exception.startTime || null,
              endTime: exception.endTime || null,
              kind: exception.kind,
            }, () => setException({ exceptionDate: '', isAvailable: false, startTime: '', endTime: '', kind: 'hard' }));
          }}>
          <p className={helpClass}>{t('exceptionsHelp')}</p>
          {upcoming.length > 0 && (
            <ul className="divide-y divide-zinc-300 dark:divide-zinc-700">
              {upcoming.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <span className="text-base [overflow-wrap:anywhere]">
                    {t('exceptionLine', {
                      date: day(row.exceptionDate),
                      what: row.startTime && row.endTime
                        ? t(row.isAvailable ? 'onlyWindow' : 'offWindow', { start: row.startTime, end: row.endTime })
                        : t(row.isAvailable ? 'availableDay' : 'offDay'),
                    })}
                    {row.kind === 'soft' && ` ${t('preferenceSuffix')}`}
                  </span>
                  <button type="button" disabled={exceptions.pending} className={secondaryButtonClass}
                    aria-label={t('removeException', { date: day(row.exceptionDate) })}
                    onClick={() => void writeException({ removeId: row.id })}>
                    {t('remove')}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <fieldset disabled={exceptions.pending} className="grid gap-5 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-medium">{t('addException')}</legend>
            <div className="space-y-2 sm:col-span-2">
              <label htmlFor={`${id}-date`} className={labelClass}>{t('exceptionDate')}</label>
              <input id={`${id}-date`} type="date" required min={from} value={exception.exceptionDate} className={fieldClass}
                onChange={(event) => { setException((current) => ({ ...current, exceptionDate: event.target.value })); exceptions.clear(); }} />
            </div>
            <div className="space-y-2">
              <label htmlFor={`${id}-exception-start`} className={labelClass}>{t('startTimeOptional')}</label>
              <input id={`${id}-exception-start`} type="time" value={exception.startTime} className={fieldClass}
                aria-describedby={`${id}-exception-help`}
                onChange={(event) => { setException((current) => ({ ...current, startTime: event.target.value })); exceptions.clear(); }} />
            </div>
            <div className="space-y-2">
              <label htmlFor={`${id}-exception-end`} className={labelClass}>{t('endTimeOptional')}</label>
              <input id={`${id}-exception-end`} type="time" value={exception.endTime} className={fieldClass}
                onChange={(event) => { setException((current) => ({ ...current, endTime: event.target.value })); exceptions.clear(); }} />
            </div>
            <p id={`${id}-exception-help`} className={`${helpClass} sm:col-span-2`}>{t('exceptionWindowHelp')}</p>
            <label htmlFor={`${id}-available`} className={`${checkboxLabelClass} sm:col-span-2`}>
              <input id={`${id}-available`} type="checkbox" checked={exception.isAvailable} className={checkboxClass}
                onChange={(event) => { setException((current) => ({ ...current, isAvailable: event.target.checked })); exceptions.clear(); }} />
              {t('isAvailable')}
            </label>
            <div className="sm:col-span-2">
              {kindSelect(`${id}-exception-kind`, exception.kind, (kind) => { setException((current) => ({ ...current, kind })); exceptions.clear(); })}
            </div>
          </fieldset>
          <Feedback error={exceptions.error && t(exceptions.error)} saved={exceptions.saved && !exceptions.pending} message={t('exceptionSaved')} node={exceptions.feedback} />
          <p role="status" className="sr-only">{exceptions.pending ? t('saving') : ''}</p>
          <button type="submit" disabled={exceptions.pending} aria-busy={exceptions.pending} className={buttonClass}>{t(exceptions.pending ? 'saving' : 'addExceptionAction')}</button>
        </form>
      </details>
    </div>
  );
}
