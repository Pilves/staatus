'use client';

import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useDelayedPending } from '@/components/kit/use-delayed-pending';

export const optionClass = 'flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-zinc-300 p-3 has-[:checked]:border-zinc-500 has-[:checked]:bg-zinc-100 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent dark:border-zinc-700 dark:has-[:checked]:border-zinc-500 dark:has-[:checked]:bg-zinc-900';

/**
 * One owner setting picked from a short list (calendar display, hours basis),
 * posted as `{ [field]: choice }`. Each choice has a `label` and `help` in `namespace`.
 */
export function ChoiceForm({ endpoint, namespace, field, choices, initial }: {
  endpoint: string;
  namespace: 'OwnerCalendarDisplay' | 'OwnerHoursBasis' | 'OwnerPaidHoursSource';
  field: string;
  choices: readonly string[];
  initial: string;
}) {
  const t = useTranslations(namespace) as (key: string) => string;
  const router = useRouter();
  const [value, setValue] = useState(initial);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');

  const submitting = useRef(false);
  const saving = state === 'saving';
  const showPending = useDelayedPending(saving);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setState('saving');
    try {
      const response = await fetch(endpoint, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: value }),
      });
      setState(response.ok ? 'saved' : 'failed');
      if (response.ok) router.refresh();
    } catch {
      setState('failed');
    } finally { submitting.current = false; }
  }

  return (<>
    <p role="status" className="sr-only">{saving ? t('saving') : ''}</p>
    <form method="post" action={endpoint} onSubmit={submit} aria-busy={saving} className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="sr-only">{t('title')}</legend>
        {choices.map((choice) => (
          <label key={choice} className={optionClass}>
            <input type="radio" name={field} value={choice} checked={value === choice} disabled={saving}
              onChange={() => { setValue(choice); setState('idle'); }} className="mt-1 size-4 shrink-0 accent-[var(--accent)]" />
            <span>
              <span className="block text-base font-medium">{t(`${choice}.label`)}</span>
              <span className="block text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t(`${choice}.help`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {state === 'failed' && <p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t('failed')}</p>}
      <p role="status" className="text-sm leading-6 text-zinc-700 dark:text-zinc-300">{state === 'saved' ? t('saved') : ''}</p>
      <button type="submit" disabled={saving} aria-busy={saving} className="min-h-12 w-full touch-manipulation select-none rounded-md bg-accent px-5 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait sm:w-auto">{t(showPending ? 'saving' : 'save')}</button>
    </form>
  </>);
}
