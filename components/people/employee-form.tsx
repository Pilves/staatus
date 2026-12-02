'use client';

import { useId, useState, type FormEvent } from 'react';
import { birthDateProblem, MIN_WORKING_AGE } from '@/lib/people/input';
import { maxHours, type HoursBasis } from '@/lib/people/hours-basis';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { usePanel, usePanelDirty } from '@/components/kit/panel';
import { buttonClass, checkboxClass, checkboxLabelClass, fieldClass, helpClass, labelClass, useFormSubmit } from '../kit/form-kit';

type Option = { id: string; name: string };
type Employee = {
  id: string; firstName: string; lastName: string; email: string | null; phone: string | null;
  isMinor: boolean; compulsoryEducation: boolean; dateOfBirth: string | null;
  minWeeklyHours: number | null; maxWeeklyHours: number | null;
  summedWorkingTime: boolean;
  locationIds: string[]; roleIds: string[]; mainRoleId?: string | null;
};
/** Certification id → issued date, for the ones this person holds. */
export type Held = Record<string, string>;

function toState(employee: Employee) {
  return {
    firstName: employee.firstName, lastName: employee.lastName, email: employee.email ?? '',
    phone: employee.phone ?? '',
    isMinor: employee.isMinor,
    compulsoryEducation: employee.compulsoryEducation, dateOfBirth: employee.dateOfBirth ?? '',
    minWeeklyHours: employee.minWeeklyHours === null ? '' : String(employee.minWeeklyHours),
    maxWeeklyHours: employee.maxWeeklyHours === null ? '' : String(employee.maxWeeklyHours),
    summedWorkingTime: employee.summedWorkingTime,
  };
}

function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/**
 * A role/location checkbox wall with no ceiling was an unlabeled block past
 * ~8 items. The count makes the current selection legible without opening
 * every box; the filter (only shown once there is something to filter) is a
 * plain substring match, not a combobox — the item count here is café-scale.
 */
export function OptionsFieldset({ legend, items, selected, onToggle }: {
  legend: string; items: Option[]; selected: string[]; onToggle: (id: string, checked: boolean) => void;
}) {
  const t = useTranslations('OwnerEmployees');
  const [filter, setFilter] = useState('');
  if (items.length === 0) return false;
  const shown = filter ? items.filter((item) => item.name.toLowerCase().includes(filter.toLowerCase())) : items;
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-medium">{legend} · {t('selectedCount', { count: selected.length })}</legend>
      {items.length > 8 && (
        <input type="search" value={filter} placeholder={t('filterOptions')} aria-label={t('filterOptions')}
          onChange={(event) => setFilter(event.target.value)} className={fieldClass} />
      )}
      <div className="flex flex-wrap gap-x-6">
        {shown.map((item) => (
          <label key={item.id} className={checkboxLabelClass}>
            <input type="checkbox" checked={selected.includes(item.id)} onChange={(event) => onToggle(item.id, event.target.checked)} className={checkboxClass} />
            <span className="[overflow-wrap:anywhere]">{item.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The person's Details, edited in the panel the Edit link opens. Certifications
 * are a tick-list with issued dates here (D4): the one save writes the person,
 * then only the certifications whose tick or date changed.
 */
export function EmployeeForm({ employee, hoursBasis, locations, roles, certifications, held }: {
  employee: Employee; locations: Option[]; roles: Option[];
  /** The business's (ADR 0045): the two hours fields are a week's or a month's. */
  hoursBasis: HoursBasis;
  /** Null when the certification read failed: the list is left out rather than shown empty. */
  certifications: Option[] | null; held: Held;
}) {
  const t = useTranslations('OwnerEmployees');
  const month = hoursBasis === 'month';
  const ceiling = maxHours(hoursBasis);
  const id = useId();
  const router = useRouter();
  const { close } = usePanel();
  const { pending, error, feedback, send, clear } = useFormSubmit();
  const [values, setValues] = useState(() => toState(employee));
  const [locationIds, setLocationIds] = useState<string[]>(employee.locationIds);
  const [roleIds, setRoleIds] = useState<string[]>(employee.roleIds);
  const [mainRoleId, setMainRoleId] = useState(employee.mainRoleId ?? '');
  const [ticks, setTicks] = useState<Held>(held);
  const [syncing, setSyncing] = useState(false);
  const [certificationError, setCertificationError] = useState(false);
  const [hoursError, setHoursError] = useState<'hoursOrder' | 'hoursCap' | 'hoursCapMonth' | null>(null);
  const [birthError, setBirthError] = useState<ReturnType<typeof birthDateProblem>>(null);
  const busy = pending || syncing;
  usePanelDirty(
    JSON.stringify(values) !== JSON.stringify(toState(employee))
    || [...locationIds].sort().join() !== [...employee.locationIds].sort().join()
    || [...roleIds].sort().join() !== [...employee.roleIds].sort().join()
    || mainRoleId !== (employee.mainRoleId ?? '')
    || Object.keys({ ...ticks, ...held }).some((key) => ticks[key] !== held[key]),
  );

  function set<K extends keyof ReturnType<typeof toState>>(key: K, value: ReturnType<typeof toState>[K]) {
    setValues((current) => ({ ...current, [key]: value }));
    clear();
  }

  function toggle(current: string[], update: (next: string[]) => void, value: string, checked: boolean) {
    update(checked ? [...current, value] : current.filter((item) => item !== value));
    clear();
  }

  function tick(certificationId: string, issuedDate: string | null) {
    setTicks((current) => {
      const next = { ...current, [certificationId]: issuedDate ?? '' };
      if (issuedDate === null) delete next[certificationId];
      return next;
    });
    setCertificationError(false);
  }

  async function syncCertifications() {
    for (const { id: certificationId } of certifications ?? []) {
      const was = held[certificationId];
      const now = ticks[certificationId];
      const endpoint = `/api/owner/certifications/${certificationId}/assignments`;
      const request = now && now !== was
        ? fetch(endpoint, {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ employeeId: employee.id, issuedDate: now }),
        })
        : !now && was ? fetch(`${endpoint}/${employee.id}`, { method: 'DELETE', credentials: 'same-origin' }) : null;
      if (request && !(await request.then((response) => response.ok, () => false))) return false;
    }
    return true;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    // The API answers a plain 400 for these; naming the field is the form's job.
    const min = values.minWeeklyHours === '' ? null : Number(values.minWeeklyHours);
    const max = values.maxWeeklyHours === '' ? null : Number(values.maxWeeklyHours);
    const hoursProblem = (min ?? 0) > ceiling || (max ?? 0) > ceiling ? (month ? 'hoursCapMonth' : 'hoursCap')
      : min !== null && max !== null && min > max ? 'hoursOrder' : null;
    setHoursError(hoursProblem);
    const birthProblem = values.dateOfBirth ? birthDateProblem(values.dateOfBirth, today()) : null;
    setBirthError(birthProblem);
    if (hoursProblem || birthProblem) return;
    let saved = false;
    await send(`/api/owner/employees/${employee.id}`, {
      firstName: values.firstName,
      lastName: values.lastName,
      email: values.email.trim() || null,
      phone: values.phone.trim() || null,
      isMinor: values.isMinor,
      // Only a minor can be in compulsory education, so unticking "minor"
      // cannot leave a contradictory flag behind on the record.
      compulsoryEducation: values.isMinor && values.compulsoryEducation,
      dateOfBirth: values.dateOfBirth || null,
      minWeeklyHours: values.minWeeklyHours === '' ? null : Number(values.minWeeklyHours),
      maxWeeklyHours: values.maxWeeklyHours === '' ? null : Number(values.maxWeeklyHours),
      summedWorkingTime: values.summedWorkingTime,
      locationIds,
      roleIds,
      mainRoleId: mainRoleId || null,
    }, 'employee', () => { saved = true; });
    if (!saved) return;
    setSyncing(true);
    const synced = await syncCertifications();
    setSyncing(false);
    router.refresh();
    if (synced) close();
    else setCertificationError(true);
  }

  const text = (key: 'firstName' | 'lastName' | 'email' | 'phone', type: string, max: number) => (
    <div className="space-y-2">
      <label htmlFor={`${id}-${key}`} className={labelClass}>{t(key)}</label>
      <input id={`${id}-${key}`} name={key} type={type} required={key === 'firstName' || key === 'lastName'} maxLength={max}
        value={values[key]} autoComplete="off"
        onChange={(event) => set(key, event.target.value)} className={fieldClass} />
    </div>
  );

  return (
    <form onSubmit={submit} aria-busy={busy} className="space-y-6">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <fieldset disabled={busy} className="space-y-6">
        <div className="grid gap-5 sm:grid-cols-2">
          {text('firstName', 'text', 100)}
          {text('lastName', 'text', 100)}
        </div>
        {text('email', 'email', 320)}
        {text('phone', 'tel', 40)}
        <OptionsFieldset legend={t('roles')} items={roles} selected={roleIds} onToggle={(optionId, checked) => { toggle(roleIds, setRoleIds, optionId, checked); if (!checked && mainRoleId === optionId) setMainRoleId(''); }} />
        {roleIds.length > 0 && <div>
          <label htmlFor={`${id}-mainRole`} className={labelClass}>{t('mainScheduleRole')}</label>
          <select id={`${id}-mainRole`} className={fieldClass} value={mainRoleId} onChange={event => { setMainRoleId(event.target.value); clear(); }}>
            <option value="">{t('firstRoleInOrder')}</option>
            {roles.filter(role => roleIds.includes(role.id)).map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
          </select>
        </div>}
        <OptionsFieldset legend={t('locations')} items={locations} selected={locationIds} onToggle={(optionId, checked) => toggle(locationIds, setLocationIds, optionId, checked)} />
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <label htmlFor={`${id}-minWeeklyHours`} className={labelClass}>{t(month ? 'minMonthlyHours' : 'minWeeklyHours')}</label>
            <input id={`${id}-minWeeklyHours`} name="minWeeklyHours" type="number" inputMode="numeric" min={0} max={ceiling} step={1} value={values.minWeeklyHours} aria-describedby={`${id}-hours-help`} onChange={(event) => set('minWeeklyHours', event.target.value)} className={fieldClass} />
          </div>
          <div className="space-y-2">
            <label htmlFor={`${id}-maxWeeklyHours`} className={labelClass}>{t(month ? 'maxMonthlyHours' : 'maxWeeklyHours')}</label>
            <input id={`${id}-maxWeeklyHours`} name="maxWeeklyHours" type="number" inputMode="numeric" min={0} max={ceiling} step={1} value={values.maxWeeklyHours} aria-describedby={`${id}-hours-help`} aria-invalid={hoursError !== null || undefined} onChange={(event) => set('maxWeeklyHours', event.target.value)} className={fieldClass} />
          </div>
          <p id={`${id}-hours-help`} className={`${helpClass} sm:col-span-2`}>{t('hoursHelp')}</p>
          {hoursError && <p role="alert" className="text-sm leading-6 text-red-700 sm:col-span-2 dark:text-red-300">{t(hoursError, { max: ceiling })}</p>}
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-summedWorkingTime`} className={checkboxLabelClass}>
            <input id={`${id}-summedWorkingTime`} name="summedWorkingTime" type="checkbox" checked={values.summedWorkingTime} aria-describedby={`${id}-summedWorkingTime-help`} onChange={(event) => set('summedWorkingTime', event.target.checked)} className={checkboxClass} />
            {t('summedWorkingTime')}
          </label>
          <p id={`${id}-summedWorkingTime-help`} className={helpClass}>{t('summedWorkingTimeHelp')}</p>
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-dateOfBirth`} className={labelClass}>{t('dateOfBirth')}</label>
          <input id={`${id}-dateOfBirth`} name="dateOfBirth" type="date" value={values.dateOfBirth} max={today()}
            aria-invalid={birthError !== null || undefined} aria-describedby={birthError ? `${id}-dateOfBirth-error` : undefined}
            onChange={(event) => { set('dateOfBirth', event.target.value); setBirthError(null); }} className={fieldClass} />
          {birthError && <p id={`${id}-dateOfBirth-error`} role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t(birthError, { age: MIN_WORKING_AGE })}</p>}
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-isMinor`} className={checkboxLabelClass}>
            <input id={`${id}-isMinor`} name="isMinor" type="checkbox" checked={values.isMinor} onChange={(event) => set('isMinor', event.target.checked)} className={checkboxClass} />
            {t('under18')}
          </label>
          {/* Only shown for a minor: for anyone else the answer changes nothing
              the generator does, and the question is noise on the form. */}
          {values.isMinor && (
            <div className="space-y-2 border-l-2 border-zinc-200 pl-4 dark:border-zinc-700">
              <label htmlFor={`${id}-compulsoryEducation`} className={checkboxLabelClass}>
                <input id={`${id}-compulsoryEducation`} name="compulsoryEducation" type="checkbox" checked={values.compulsoryEducation} aria-describedby={`${id}-compulsoryEducation-help`} onChange={(event) => set('compulsoryEducation', event.target.checked)} className={checkboxClass} />
                {t('compulsoryEducation')}
              </label>
              <p id={`${id}-compulsoryEducation-help`} className={helpClass}>{t('compulsoryEducationHelp')}</p>
            </div>
          )}
        </div>
        {certifications && certifications.length > 0 && (
          <fieldset className="space-y-1">
            <legend className="mb-2 text-sm font-medium">{t('certifications')}</legend>
            {certifications.map((certification) => {
              const issued = ticks[certification.id];
              return (
                <div key={certification.id} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <label className={checkboxLabelClass}>
                    <input type="checkbox" checked={issued !== undefined} className={checkboxClass}
                      onChange={(event) => tick(certification.id, event.target.checked ? today() : null)} />
                    <span className="[overflow-wrap:anywhere]">{certification.name}</span>
                  </label>
                  {issued !== undefined && (
                    <label className="flex items-center gap-2 text-sm">
                      {t('issued')}
                      <input type="date" required value={issued} onChange={(event) => tick(certification.id, event.target.value)}
                        className={fieldClass.replace('w-full', 'w-auto')} />
                    </label>
                  )}
                </div>
              );
            })}
          </fieldset>
        )}
      </fieldset>
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p>}
      {certificationError && <p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t('certificationsError')}</p>}
      <p role="status" className="sr-only">{busy ? t('saving') : ''}</p>
      <button type="submit" disabled={busy} aria-busy={busy} className={buttonClass}>{t(busy ? 'saving' : 'save')}</button>
    </form>
  );
}
