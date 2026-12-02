'use client';

import { useId, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { buttonClass, fieldClass, helpClass, labelClass, secondaryButtonClass, selectClass, useFormSubmit } from '@/components/kit/form-kit';
import type { HoursAllowanceView } from '@/modules/scheduling/server/hours-allowances';

export function HoursAllowanceForm({ periodId, view }: { periodId: string; view: HoursAllowanceView }) {
  const t = useTranslations('HoursAllowance');
  const locale = useLocale();
  const id = useId();
  const [employeeId, setEmployeeId] = useState(view.people[0]?.id ?? '');
  const [month, setMonth] = useState(view.months.at(-1) ?? '');
  const [hours, setHours] = useState('260');
  const [reason, setReason] = useState('');
  const { pending, saved, error, feedback, send } = useFormSubmit();
  const api = `/api/owner/periods/${encodeURIComponent(periodId)}/hours-allowances`;
  const monthLabel = (value: string) => new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}-01T00:00:00Z`));
  return (
    <section aria-labelledby={`${id}-title`} className="mt-8">
      <h2 id={`${id}-title`} className="text-lg font-medium">{t('heading')}</h2>
      <p className={`${helpClass} mt-1`}>{t('help')}</p>
      {view.people.length === 0 ? <p className={`${helpClass} mt-3`}>{t('empty')}</p> : (
        <details className="mt-3">
          <summary className="min-h-11 cursor-pointer py-2 font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">{t('override')}</summary>
          <form className="mt-3 max-w-xl space-y-4" onSubmit={(event) => {
            event.preventDefault();
            void send(api, { employeeId, month, hours: Number(hours), reason }, null);
          }}>
            <label className={labelClass} htmlFor={`${id}-person`}>{t('person')}
              <select id={`${id}-person`} className={`${selectClass} mt-1`} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} disabled={pending} required>
                {view.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <label className={labelClass} htmlFor={`${id}-month`}>{t('month')}
              <select id={`${id}-month`} className={`${selectClass} mt-1`} value={month} onChange={(e) => setMonth(e.target.value)} disabled={pending} required>
                {view.months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
              </select>
            </label>
            <label className={labelClass} htmlFor={`${id}-hours`}>{t('hours')}
              <input id={`${id}-hours`} type="number" min="0.25" max="744" step="0.25" className={`${fieldClass} mt-1`} value={hours} onChange={(e) => setHours(e.target.value)} disabled={pending} required />
            </label>
            <label className={labelClass} htmlFor={`${id}-reason`}>{t('reason')}
              <input id={`${id}-reason`} className={`${fieldClass} mt-1`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} disabled={pending} required />
            </label>
            <button type="submit" className={buttonClass} disabled={pending} aria-busy={pending}>{pending ? t('saving') : t('approve')}</button>
          </form>
        </details>
      )}
      {view.allowances.length > 0 && <ul className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
        {view.allowances.map((a) => <li key={`${a.employeeId}-${a.month}`} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div>
            <p className="font-medium">{t('approved', { name: view.people.find((p) => p.id === a.employeeId)?.name ?? '', month: monthLabel(a.month), hours: a.hours })}</p>
            <p className={helpClass}>{a.reason}</p>
          </div>
          <button type="button" className={secondaryButtonClass} disabled={pending} aria-label={t('revokePerson', { name: view.people.find((p) => p.id === a.employeeId)?.name ?? '', month: monthLabel(a.month) })}
            onClick={() => void send(api, { employeeId: a.employeeId, month: a.month, hours: null, reason: a.reason }, null)}>{t('revoke')}</button>
        </li>)}
      </ul>}
      {(error || saved) && <p ref={feedback} tabIndex={-1} role={error ? 'alert' : 'status'} className="mt-3 text-sm focus:outline-none">{error ? t(error) : t('saved')}</p>}
    </section>
  );
}
