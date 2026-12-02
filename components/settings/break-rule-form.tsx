'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { fieldClass, labelClass } from '@/components/kit/form-styles';

/**
 * The break rule a new shift takes (ADR 0059): how many unpaid
 * minutes, on a shift longer than how many hours. Posted as
 * `{ minutes, afterMinutes }`; 0 minutes plans no break.
 */
export function BreakRuleForm({ initial }: { initial: { minutes: number; afterMinutes: number } }) {
  const t = useTranslations('OwnerBreakRule');
  const router = useRouter();
  const [minutes, setMinutes] = useState(String(initial.minutes));
  const [hours, setHours] = useState(String(initial.afterMinutes / 60));
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const rule = { minutes: Number(minutes), afterMinutes: Math.round(Number(hours.replace(',', '.')) * 60) };
  const valid = /^\d+$/.test(minutes) && rule.minutes <= 240 && Number.isFinite(rule.afterMinutes)
    && rule.afterMinutes >= 0 && rule.afterMinutes <= 1440 && (rule.minutes === 0 || rule.minutes < rule.afterMinutes);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state === 'saving' || !valid) return;
    setState('saving');
    try {
      const response = await fetch('/api/owner/settings/break-rule', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rule),
      });
      setState(response.ok ? 'saved' : 'failed');
      if (response.ok) router.refresh();
    } catch {
      setState('failed');
    }
  }

  const change = (set: (value: string) => void) => (value: string) => { set(value); setState('idle'); };
  return (
    <form method="post" action="/api/owner/settings/break-rule" onSubmit={submit} aria-busy={state === 'saving'} className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="break-rule-minutes" className={labelClass}>{t('minutes')}</label>
          <input id="break-rule-minutes" type="number" inputMode="numeric" min={0} max={240} step={5} required
            className={`${fieldClass} mt-2 tabular-nums`} value={minutes} disabled={state === 'saving'}
            onChange={(event) => change(setMinutes)(event.target.value)} />
        </div>
        <div>
          <label htmlFor="break-rule-after" className={labelClass}>{t('afterHours')}</label>
          <input id="break-rule-after" type="number" inputMode="decimal" min={0} max={24} step={0.5} required
            className={`${fieldClass} mt-2 tabular-nums`} value={hours} disabled={state === 'saving'}
            onChange={(event) => change(setHours)(event.target.value)} />
        </div>
      </div>
      {!valid && <p className="text-sm leading-6 text-zinc-700 dark:text-zinc-300">{t('invalid')}</p>}
      {state === 'failed' && <p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t('failed')}</p>}
      <p role="status" className="text-sm leading-6 text-zinc-700 dark:text-zinc-300">{state === 'saved' ? t('saved') : state === 'saving' ? t('saving') : ''}</p>
      <button type="submit" disabled={state === 'saving' || !valid} aria-busy={state === 'saving'} className="min-h-12 w-full touch-manipulation select-none rounded-md bg-accent px-5 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:translate-y-px disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait sm:w-auto">{t(state === 'saving' ? 'saving' : 'save')}</button>
    </form>
  );
}
