'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { secondaryButtonClass, useFormSubmit } from '../../../../components/kit/form-kit';
import { PREFERENCES, type SchedulingPreference } from '@/modules/scheduling/rules/preference';

const alertClass = 'text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300';
const statusClass = 'text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300';

/**
 * The preference's browser state: three radios and an explicit save.
 * The current value is server-rendered into `current`, so the page never
 * flashes an empty or wrong choice while a fetch settles, and `useFormSubmit`
 * refreshes the server render after a save so a reload agrees with the form.
 */
export function PreferenceForm({ current }: { current: SchedulingPreference }) {
  const t = useTranslations('EmployeePreferences');
  const feedbackText = useTranslations('M18Preferences');
  const id = useId();
  const { pending, saved, error, feedback, send, clear } = useFormSubmit();
  const [choice, setChoice] = useState<SchedulingPreference>(current);
  const [baseline, setBaseline] = useState(current);
  const changed = choice !== baseline;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (changed) void send('/api/employee/preferences', { preference: choice }, null, () => setBaseline(choice), 'PUT');
      }}
      aria-busy={pending}
      className="mt-3 w-full space-y-4 text-left"
    >
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>

      <fieldset>
        <legend className="sr-only">{t('legend')}</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {PREFERENCES.map(value => <label key={value} className={`flex min-h-11 cursor-pointer items-center justify-center rounded-md border px-3 py-2 text-center text-sm font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${choice === value ? 'border-accent bg-accent text-[var(--on-accent)]' : 'border-zinc-300 text-zinc-700 dark:border-zinc-700 dark:text-zinc-300'}`}>
            <input type="radio" className="sr-only" name={`${id}-preference`} value={value} checked={choice === value} disabled={pending} onChange={() => { setChoice(value); clear(); }} />{t(value)}
          </label>)}
        </div>
        <p className="mt-3 text-sm leading-6 text-zinc-700 dark:text-zinc-300">{t(`${choice}Help`)}</p>
      </fieldset>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="submit" disabled={pending || !changed} className={secondaryButtonClass}>
          {t(pending ? 'saving' : 'save')}
        </button>
        <p ref={feedback} tabIndex={-1} role={error ? 'alert' : 'status'} className={error ? alertClass : statusClass}>
          {pending ? t('saving') : error ? t(error) : saved ? t('saved') : changed ? feedbackText('unsaved') : ''}
        </p>
      </div>
    </form>
  );
}
