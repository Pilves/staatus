'use client';

import { employeeExchangeHref } from '@/lib/http/employee-exchange';
import { useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useDelayedPending } from '@/components/kit/use-delayed-pending';
import { secondaryButtonClass } from '@/components/kit/form-kit';

type Choice = { weekday: number; choice: string };
type Shift = { startsAt: string; location: string; role: string };
export function WeekdayPreferences({ initial }: { initial: Choice[] }) {
  const t = useTranslations('WeekdayPreferences');
  const router = useRouter();
  const locale = useLocale();
  const formId = useId();
  const asValues = (choices: Choice[]) => Array.from({ length: 7 }, (_, i) => choices.find(c => c.weekday === i + 1)?.choice ?? 'none');
  const [values, setValues] = useState(() => asValues(initial));
  const [saved, setSaved] = useState(() => asValues(initial));
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [zone, setZone] = useState('UTC');
  const dirty = values.some((v, i) => v !== saved[i]);
  const submitting = useRef(false);
  const saving = state === 'saving';
  const showPending = useDelayedPending(saving);
  async function save() {
    if (submitting.current || !dirty) return;
    submitting.current = true;
    setState('saving');
    try {
      const response = await fetch('/api/employee/me/weekday-preferences', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ choices: values.flatMap((choice, i) => choice === 'none' ? [] : [{ weekday: i + 1, choice }]) }) });
      if (!response.ok) throw new Error();
      const result = await response.json() as { shifts: Shift[]; timeZone: string };
      setSaved(values); setShifts(result.shifts); setZone(result.timeZone); setState('saved');
      // Pages the nav cached before this write must not show the old value.
      router.refresh();
    } catch { setState('error'); } finally { submitting.current = false; }
  }
  return <>
    <p role="status" className="sr-only">{saving ? t('saving') : ''}</p>
    <form onSubmit={event => { event.preventDefault(); void save(); }} className="space-y-3" aria-busy={saving}>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('help')}</p>
      <div className="space-y-3">{values.map((value, index) => {
        const choices = ['none', 'want', 'cannot'] as const;
        return <fieldset key={index} className="grid gap-1 border-b border-zinc-200 py-2 sm:grid-cols-[minmax(7rem,1fr)_minmax(18rem,2fr)] sm:items-center dark:border-zinc-800">
          <legend className="sr-only">{t(`day${index + 1}`)}</legend>
          <span aria-hidden className="text-sm font-medium">{t(`day${index + 1}`)}</span>
          <div className="grid grid-cols-3 gap-1">{choices.map(choice => <label key={choice} className={`flex min-h-11 cursor-pointer items-center justify-center rounded-md border px-2 text-center text-xs font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${value === choice ? 'border-accent bg-accent text-[var(--on-accent)]' : 'border-zinc-300 text-zinc-700 dark:border-zinc-700 dark:text-zinc-300'}`}><input type="radio" className="sr-only" name={`${formId}-${index}`} value={choice} checked={value === choice} disabled={saving} onChange={() => { setValues(values.map((v, i) => i === index ? choice : v)); setState('idle'); }} />{t(choice)}</label>)}</div>
        </fieldset>;
      })}</div>
      <button type="submit" className={secondaryButtonClass} disabled={!dirty || saving} aria-busy={saving}>{t(showPending ? 'saving' : 'save')}</button>
      <div role={state === 'error' ? 'alert' : 'status'} className="text-sm">
        {state === 'error' ? t('error') : state === 'saved' ? t('saved') : !saving && dirty ? t('unsaved') : null}
        {state === 'saved' && shifts.length > 0 && <><p>{t('published')}</p><ul>{shifts.map((shift, i) => <li key={i}>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: zone }).format(new Date(shift.startsAt))} · {shift.location} · {shift.role}</li>)}</ul><Link href={employeeExchangeHref()} className="underline">{t('swaps')}</Link></>}
      </div>
    </form>
  </>;
}
