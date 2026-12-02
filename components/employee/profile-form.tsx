'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { buttonClass, fieldClass, labelClass, useFormSubmit } from '@/components/kit/form-kit';
import { useDelayedPending } from '@/components/kit/use-delayed-pending';
import { birthDateProblem, MIN_WORKING_AGE } from '@/lib/people/input';
import type { MyProfile } from '@/lib/people/profile';

const today = () => new Date().toISOString().slice(0, 10);

/**
 * The employee's own name, phone and date of birth, written to
 * `/api/employee/me/profile`. The date is checked as the owner's form checks
 * it, so the message names the field before the request goes out.
 */
export function ProfileForm({ profile }: { profile: MyProfile }) {
  const t = useTranslations('EmployeeProfile');
  const id = useId();
  const { pending, saved, error, feedback, send, clear } = useFormSubmit();
  const showPending = useDelayedPending(pending);
  const [values, setValues] = useState({
    firstName: profile.firstName, lastName: profile.lastName, phone: profile.phone ?? '', dateOfBirth: profile.dateOfBirth ?? '',
  });
  const [birthError, setBirthError] = useState<ReturnType<typeof birthDateProblem>>(null);
  const set = (key: keyof typeof values, value: string) => { setValues((current) => ({ ...current, [key]: value })); clear(); };

  async function submit(event: { preventDefault(): void }) {
    event.preventDefault();
    const problem = values.dateOfBirth ? birthDateProblem(values.dateOfBirth, today()) : null;
    setBirthError(problem);
    if (problem) return;
    await send('/api/employee/me/profile', {
      firstName: values.firstName, lastName: values.lastName,
      phone: values.phone.trim() || null, dateOfBirth: values.dateOfBirth || null,
    }, 'profile', undefined, 'PUT');
  }

  const text = (key: 'firstName' | 'lastName' | 'phone', type: string, max: number, autoComplete: string) => (
    <div className="space-y-2">
      <label htmlFor={`${id}-${key}`} className={labelClass}>{t(key)}</label>
      <input id={`${id}-${key}`} name={key} type={type} required={key !== 'phone'} maxLength={max} autoComplete={autoComplete}
        disabled={pending} value={values[key]} onChange={(event) => set(key, event.target.value)} className={fieldClass} />
    </div>
  );

  return (<>
    <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
    <form onSubmit={submit} aria-busy={pending} className="space-y-5">
      <div className="grid gap-5 sm:grid-cols-2">
        {text('firstName', 'text', 100, 'given-name')}
        {text('lastName', 'text', 100, 'family-name')}
      </div>
      {text('phone', 'tel', 40, 'tel')}
      <div className="space-y-2">
        <label htmlFor={`${id}-dateOfBirth`} className={labelClass}>{t('dateOfBirth')}</label>
        <input id={`${id}-dateOfBirth`} name="dateOfBirth" type="date" value={values.dateOfBirth} max={today()} autoComplete="bday" disabled={pending}
          aria-invalid={birthError !== null || undefined} aria-describedby={birthError ? `${id}-dateOfBirth-error` : undefined}
          onChange={(event) => { set('dateOfBirth', event.target.value); setBirthError(null); }} className={fieldClass} />
        {birthError && <p id={`${id}-dateOfBirth-error`} role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t(birthError, { age: MIN_WORKING_AGE })}</p>}
      </div>
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(['invalidRequest', 'unauthorized', 'forbidden', 'notFound'].includes(error) ? error : 'unavailable')}</p>}
      {saved && !pending && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{t('saved')}</p>}
      <button type="submit" disabled={pending} aria-busy={pending} className={buttonClass}>{t(showPending ? 'saving' : 'save')}</button>
    </form>
  </>);
}
