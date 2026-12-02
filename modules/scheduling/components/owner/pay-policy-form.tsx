'use client';

import { useId, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { checkboxClass, checkboxLabelClass, fieldClass, labelClass, secondaryButtonClass } from '@/components/kit/form-kit';

type Status = 'idle' | 'saving' | 'saved' | 'invalid' | 'error';

const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const minuteOf = (value: string) => {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
};
/** `25.00` reads as `25`, `12.50` as `12.5`. */
const plain = (percent: string) => String(Number(percent));
/** The summary line of the admin account requests. */
const summaryClass = 'min-h-11 cursor-pointer rounded-sm py-2 text-sm font-medium outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent';

/** The business's supplements, night window and counted holidays (ADR 0035); the whole policy is saved at once. */
export function PayPolicyForm({ policy, holidays }: {
  policy: {
    nightPercent: string; holidayPercent: string; overtimePercent: string;
    nightStartMinute: number; nightEndMinute: number; excludedHolidays: string[];
  };
  /** Every holiday key of the jurisdiction, in calendar order. */
  holidays: string[];
}) {
  const t = useTranslations('OwnerPayroll');
  const router = useRouter();
  const id = useId();
  const [night, setNight] = useState(plain(policy.nightPercent));
  const [holiday, setHoliday] = useState(plain(policy.holidayPercent));
  const [overtime, setOvertime] = useState(plain(policy.overtimePercent));
  const [nightStart, setNightStart] = useState(clock(policy.nightStartMinute));
  const [nightEnd, setNightEnd] = useState(clock(policy.nightEndMinute));
  const [excluded, setExcluded] = useState(new Set(policy.excludedHolidays));
  const [status, setStatus] = useState<Status>('idle');
  const counted = holidays.filter((key) => !excluded.has(key)).length;
  const edited = <T,>(set: (value: T) => void) => (value: T) => { set(value); setStatus('idle'); };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === 'saving') return;
    setStatus('saving');
    try {
      const response = await fetch('/api/owner/payroll/policy', {
        method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nightPercent: night.trim(), holidayPercent: holiday.trim(), overtimePercent: overtime.trim(),
          nightStartMinute: minuteOf(nightStart), nightEndMinute: minuteOf(nightEnd),
          excludedHolidays: holidays.filter((key) => excluded.has(key)),
        }),
      });
      setStatus(response.ok ? 'saved' : response.status === 400 ? 'invalid' : 'error');
      if (response.ok) router.refresh();
    } catch {
      setStatus('error');
    }
  }

  const percentField = (key: 'nightPercent' | 'holidayPercent' | 'overtimePercent', value: string, set: (value: string) => void) => (
    <div className="w-36 space-y-2">
      <label htmlFor={`${id}-${key}`} className={labelClass}>{t(key)}</label>
      <input id={`${id}-${key}`} inputMode="decimal" autoComplete="off" required value={value}
        onChange={(event) => edited(set)(event.target.value)} className={`${fieldClass} font-mono tabular-nums`} />
    </div>
  );

  return (
    <form onSubmit={submit} aria-busy={status === 'saving'} className="mt-4 space-y-6">
      <div className="flex flex-wrap items-end gap-4">
        {percentField('nightPercent', night, setNight)}
        {percentField('holidayPercent', holiday, setHoliday)}
        {percentField('overtimePercent', overtime, setOvertime)}
      </div>
      <fieldset className="flex flex-wrap items-end gap-4">
        <legend className={`${labelClass} mb-2`}>{t('nightWindow')}</legend>
        <div className="w-36 space-y-2">
          <label htmlFor={`${id}-night-start`} className={labelClass}>{t('nightFrom')}</label>
          <input id={`${id}-night-start`} type="time" required value={nightStart}
            onChange={(event) => edited(setNightStart)(event.target.value)} className={`${fieldClass} font-mono tabular-nums`} />
        </div>
        <div className="w-36 space-y-2">
          <label htmlFor={`${id}-night-end`} className={labelClass}>{t('nightTo')}</label>
          <input id={`${id}-night-end`} type="time" required value={nightEnd}
            onChange={(event) => edited(setNightEnd)(event.target.value)} className={`${fieldClass} font-mono tabular-nums`} />
        </div>
      </fieldset>
      {/* Closed by default: a new owner reads one line, not twelve boxes; the count says what is in force. */}
      <details>
        <summary className={summaryClass}>
          {t('holidaysCounted')} ({counted === holidays.length ? t('holidaysAll', { total: holidays.length }) : t('holidaysSome', { count: counted, total: holidays.length })})
        </summary>
        <fieldset className="mt-2">
          <legend className="sr-only">{t('holidaysCounted')}</legend>
          <p className="max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('holidaysCountedHint')}</p>
          <div className="mt-2 grid gap-x-6 sm:grid-cols-2">
            {holidays.map((key) => (
              <label key={key} className={checkboxLabelClass}>
                <input type="checkbox" className={checkboxClass} checked={!excluded.has(key)}
                  onChange={(event) => edited(setExcluded)(new Set(event.target.checked
                    ? [...excluded].filter((k) => k !== key) : [...excluded, key]))} />
                {t(`holiday.${key}`)}
              </label>
            ))}
          </div>
        </fieldset>
      </details>
      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" disabled={status === 'saving'} className={secondaryButtonClass}>
          {t(status === 'saving' ? 'saving' : 'savePolicy')}
        </button>
        <p role={status === 'invalid' || status === 'error' ? 'alert' : 'status'}
          className={`min-h-6 text-sm leading-6 ${status === 'invalid' || status === 'error' ? 'text-red-700 dark:text-red-300' : 'text-zinc-700 dark:text-zinc-300'}`}>
          {status === 'saved' ? t('saved') : status === 'invalid' ? t('policyInvalid') : status === 'error' ? t('saveFailed') : ''}
        </p>
      </div>
    </form>
  );
}
