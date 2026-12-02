'use client';

import { useId, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { fieldClass, helpClass, labelClass, secondaryButtonClass, selectClass } from '@/components/kit/form-kit';
import { formatDay } from '@/lib/i18n/dates';

type Status = 'idle' | 'saving' | 'saved' | 'invalid' | 'closed' | 'error';
type Person = {
  employeeId: string;
  name: string;
  /** The person's own rate in force today, an override of every role's rate, or their monthly salary when `per` is `month`. */
  rate: string | null;
  per: 'hour' | 'month';
  contractWeeklyHours: string | null;
  /** The roles held: the role's rate today and the person's override for that one role. */
  roles: { roleId: string; role: string; roleRate: string | null; ownRate: string | null }[];
  /** Rate changes dated after today; `roleId` null is the override for every role, a null `rate` ends it. */
  upcoming: { roleId: string | null; from: string; rate: string | null; per: 'hour' | 'month' }[];
};
/** `scope` is the role the typed rate is for, `ALL` for every role, `SALARY` a monthly salary for every role. */
type Row = { scope: string; rate: string; from: string; hours: string };
/** What the editor last knew to be stored: the rate per scope and the hours. */
type Base = { rates: Record<string, string>; hours: string };

const ALL = '';
/** Not a role id: a salary is one level with `ALL` (ADR 0046), saved as `per: 'month'`. */
const SALARY = 'month';
const baseOf = (person: Person): Base => ({
  rates: Object.fromEntries([
    [ALL, person.per === 'hour' ? person.rate ?? '' : ''], [SALARY, person.per === 'month' ? person.rate ?? '' : ''],
    ...person.roles.map((r) => [r.roleId, r.ownRate ?? '']),
  ]),
  hours: person.contractWeeklyHours === null ? '' : String(Number(person.contractWeeklyHours)),
});
const typedRate = (value: string) => value.trim().replace(',', '.');
/** `8,5` typed over a stored `8.50` is not a change. */
const sameRate = (typed: string, stored: string) => {
  const value = typedRate(typed);
  return value === stored || (value !== '' && stored !== '' && Number(value) === Number(stored));
};
/** Nobody has set what this person earns: no own rate, salary or role rate. */
const unpaid = (person: Person) => person.rate === null && person.roles.every((r) => r.ownRate === null && r.roleRate === null);

/**
 * Every employee's pay terms as a table to read, with one person edited at a
 * time (owner, 2026-10-27: a form field per person and column did not scale).
 * A rate is dated (ADR 0044): the typed figure applies from the chosen day,
 * today by default, to every role or to the one selected, and the work before
 * that day keeps the rate it was done at. The rate is an optional override of
 * the role rates (ADR 0038), or a monthly salary for every role (ADR 0046).
 */
/** `hoursBasis` (ADR 0045): the agreed hours are a week's or a month's. */
export function PayTermsForm({ people, today, hoursBasis }: { people: Person[]; today: string; hoursBasis: 'week' | 'month' }) {
  const t = useTranslations('OwnerPayroll');
  const locale = useLocale();
  const [query, setQuery] = useState('');
  const [onlyUnpaid, setOnlyUnpaid] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const id = useId();
  const editId = (employeeId: string) => `${id}-${employeeId}-edit`;
  // The editor closes on save, so its Save button goes: focus returns to the row's Edit.
  const done = (employeeId: string) => {
    setEditing(null);
    setSaved(true);
    requestAnimationFrame(() => document.getElementById(editId(employeeId))?.focus());
  };
  const money = (value: string) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(Number(value));
  const needle = query.trim().toLocaleLowerCase();
  const missing = people.filter(unpaid).length;
  const shown = people.filter((p) => (!onlyUnpaid || unpaid(p)) && (!needle || p.name.toLocaleLowerCase().includes(needle)));
  const pay = (person: Person) => {
    if (person.rate !== null) return t(person.per === 'month' ? 'perMonth' : 'perHour', { amount: money(person.rate) });
    const rates = new Set(person.roles.map((r) => r.ownRate ?? r.roleRate).filter((r): r is string => r !== null).map(Number));
    return rates.size === 1 ? t('perHour', { amount: money(String([...rates][0])) }) : rates.size > 1 ? t('byRole') : '—';
  };
  const applies = (person: Person) => person.rate !== null ? t(person.per === 'month' ? 'monthlySalary' : 'allRoles')
    : unpaid(person) ? '—' : t('byRole');
  const notes = (person: Person) => [
    ...(person.rate === null && person.roles.length > 1 && person.roles.some((r) => (r.ownRate ?? r.roleRate) !== null) ? person.roles.map((r) => t('paidInRole', { role: r.role, rate: r.ownRate ?? r.roleRate ?? '—' })) : []),
    ...person.upcoming.map((change) => {
      const role = person.roles.find((r) => r.roleId === change.roleId)?.role;
      const date = formatDay(locale, change.from);
      const rate = change.rate ?? t('roleRate');
      return role ? t('upcomingRole', { date, rate, role }) : change.per === 'month' ? t('upcomingSalary', { date, rate }) : t('upcoming', { date, rate });
    }),
  ];
  const hours = (person: Person) => person.contractWeeklyHours === null ? '—'
    : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(Number(person.contractWeeklyHours));
  const head = 'px-3 py-3 text-left text-sm font-medium whitespace-nowrap';

  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center gap-3">
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('ratesSearch')}
          aria-label={t('ratesSearch')} autoComplete="off" className={`${fieldClass} sm:max-w-xs`} />
        {/* Kept while on, so the filter can be switched off after the last rate is set. */}
        {(missing > 0 || onlyUnpaid) && (
          <button type="button" aria-pressed={onlyUnpaid} onClick={() => setOnlyUnpaid(!onlyUnpaid)}
            className={`${secondaryButtonClass} ${onlyUnpaid ? 'border-accent bg-zinc-100 dark:bg-zinc-900' : ''}`}>
            {t('ratesMissing', { count: missing })}
          </button>
        )}
        <p className="text-sm text-zinc-600 tabular-nums dark:text-zinc-400" aria-live="polite">{t('ratesShown', { shown: shown.length, total: people.length })}</p>
        <p role="status" className="text-sm text-zinc-700 dark:text-zinc-300">{saved ? t('saved') : ''}</p>
      </div>
      <div className="mt-4 overflow-x-auto rounded-md border border-zinc-300 dark:border-zinc-700">
        <table className="w-full min-w-[40rem] text-sm">
          <thead className="bg-zinc-100 dark:bg-zinc-900">
            <tr className="border-b border-zinc-300 dark:border-zinc-700">
              <th scope="col" className={head}>{t('employee')}</th>
              <th scope="col" className={`${head} w-44`}>{t('payColumn')}</th>
              <th scope="col" className={`${head} w-56`}>{t('appliesTo')}</th>
              <th scope="col" className={`${head} w-48 text-right`}>{t(hoursBasis === 'month' ? 'contractHoursMonth' : 'contractHours')}</th>
              <th scope="col" className={`${head} w-24`}><span className="sr-only">{t('edit')}</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {shown.map((person) => {
              const lines = notes(person);
              const open = editing === person.employeeId;
              return [
                <tr key={person.employeeId} className={open ? 'bg-zinc-100 dark:bg-zinc-900' : undefined}>
                  <th scope="row" className="px-3 py-3 text-left align-top font-medium [overflow-wrap:anywhere]">
                    {person.name}
                    {lines.length > 0 && <span className={`${helpClass} block font-normal`}>{lines.join(' · ')}</span>}
                  </th>
                  <td className={`px-3 py-3 align-top font-mono tabular-nums whitespace-nowrap ${unpaid(person) ? 'text-zinc-500' : ''}`}>{pay(person)}</td>
                  <td className="px-3 py-3 align-top text-zinc-700 dark:text-zinc-300">{applies(person)}</td>
                  <td className="px-3 py-3 text-right align-top font-mono tabular-nums">{hours(person)}</td>
                  <td className="px-2 py-1.5 text-right align-top">
                    <button type="button" id={editId(person.employeeId)} aria-expanded={open} onClick={() => { setSaved(false); setEditing(open ? null : person.employeeId); }}
                      aria-label={`${t(open ? 'cancel' : 'edit')}: ${person.name}`}
                      className="inline-flex min-h-11 touch-manipulation items-center rounded-md px-3 font-medium underline underline-offset-4 hover:decoration-accent focus-visible:outline-2 focus-visible:outline-accent">
                      {t(open ? 'cancel' : 'edit')}
                    </button>
                  </td>
                </tr>,
                open && <tr key={`${person.employeeId}-edit`} className="bg-zinc-100 dark:bg-zinc-900">
                  <td colSpan={5} className="px-3 pb-5">
                    <PayTermsEditor person={person} today={today} hoursBasis={hoursBasis} onDone={() => done(person.employeeId)} />
                  </td>
                </tr>,
              ];
            })}
          </tbody>
        </table>
        {shown.length === 0 && <p className={`${helpClass} px-3 py-4`}>{t('ratesNone')}</p>}
      </div>
    </div>
  );
}

/** One person's rate and agreed hours, saved on their own: a refused write leaves the others untouched. */
function PayTermsEditor({ person, today, hoursBasis, onDone }: { person: Person; today: string; hoursBasis: 'week' | 'month'; onDone: () => void }) {
  const hoursLabel = hoursBasis === 'month' ? 'contractHoursMonth' : 'contractHours';
  const t = useTranslations('OwnerPayroll');
  const router = useRouter();
  const id = useId();
  const base = baseOf(person);
  const [row, setRow] = useState<Row>(() => {
    const scope = person.per === 'month' && person.rate !== null ? SALARY : ALL;
    return { scope, rate: base.rates[scope], from: today, hours: base.hours };
  });
  const [status, setStatus] = useState<Status>('idle');
  const rateChanged = !sameRate(row.rate, base.rates[row.scope] ?? '');
  const hoursChanged = row.hours.trim() !== base.hours;
  const edit = (patch: Partial<Row>) => { setRow({ ...row, ...patch }); setStatus('idle'); };
  const held = person.roles.find((r) => r.roleId === row.scope);
  // What an empty field leaves the person on: for one role its rate behind the override, for all roles the one rate the roles share.
  const shared = new Set(person.roles.map((r) => r.roleRate === null ? null : Number(r.roleRate)));
  const hourly = person.per === 'hour' ? person.rate : null;
  const placeholder = row.scope === SALARY ? '—' : held ? hourly ?? held.roleRate ?? '—'
    : shared.size === 1 && !shared.has(null) ? person.roles[0].roleRate! : '—';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === 'saving' || !(rateChanged || hoursChanged)) return;
    setStatus('saving');
    const outcome = (response: Response): Status =>
      response.ok ? 'saved' : response.status === 400 ? 'invalid' : response.status === 409 ? 'closed' : 'error';
    try {
      const results = await Promise.all([
        rateChanged ? fetch('/api/owner/payroll/rates', {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            employeeId: person.employeeId,
            ...(row.scope === SALARY ? { per: 'month' } : row.scope === ALL ? {} : { roleId: row.scope }),
            rate: typedRate(row.rate) === '' ? null : typedRate(row.rate), ...(row.from ? { from: row.from } : {}),
          }),
        }).then(outcome) : 'saved' as const,
        hoursChanged ? fetch(`/api/owner/payroll/employees/${person.employeeId}`, {
          method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contractWeeklyHours: row.hours.trim() === '' ? null : Number(row.hours.replace(',', '.')) }),
        }).then(outcome) : 'saved' as const,
      ]);
      const failed = results.find((r) => r !== 'saved');
      if (results.includes('saved')) router.refresh();
      if (failed) setStatus(failed);
      else onDone();
    } catch {
      setStatus('error');
    }
  }

  const failed = status === 'invalid' || status === 'error' || status === 'closed';
  const field = (name: string) => `${id}-${name}`;
  return (
    <form onSubmit={submit} aria-busy={status === 'saving'} aria-label={person.name} className="pt-2">
      <div className="grid gap-4 sm:grid-cols-[12rem_9rem_11rem_9rem_auto] sm:items-end">
        <div className="space-y-2">
          <label className={labelClass} htmlFor={field('scope')}>{t('appliesTo')}</label>
          <select id={field('scope')} value={row.scope} onChange={(event) => edit({ scope: event.target.value, rate: base.rates[event.target.value] ?? '' })} className={selectClass}>
            <option value={ALL}>{t('allRoles')}</option>
            <option value={SALARY}>{t('monthlySalary')}</option>
            {person.roles.map((r) => <option key={r.roleId} value={r.roleId}>{r.role}</option>)}
          </select>
        </div>
        <div className="space-y-2">
          <label className={labelClass} htmlFor={field('rate')}>{t('rate')}</label>
          <input id={field('rate')} inputMode="decimal" autoComplete="off" value={row.rate} placeholder={placeholder}
            onChange={(event) => edit({ rate: event.target.value })} className={`${fieldClass} font-mono tabular-nums`} />
        </div>
        <div className="space-y-2">
          <label className={labelClass} htmlFor={field('from')}>{t('from')}</label>
          <input id={field('from')} type="date" value={row.from} required onChange={(event) => edit({ from: event.target.value })}
            className={`${fieldClass} font-mono tabular-nums`} />
        </div>
        <div className="space-y-2">
          <label className={labelClass} htmlFor={field('hours')}>{t(hoursLabel)}</label>
          <input id={field('hours')} type="number" inputMode="decimal" min={0.5} max={hoursBasis === 'month' ? 174 : 40} step={0.5} value={row.hours} placeholder="—"
            onChange={(event) => edit({ hours: event.target.value })} className={`${fieldClass} font-mono tabular-nums`} />
        </div>
        <button type="submit" disabled={status === 'saving' || !(rateChanged || hoursChanged)} className={`${secondaryButtonClass} sm:justify-self-start`}>
          {t(status === 'saving' ? 'saving' : 'save')}
        </button>
      </div>
      <p role={failed ? 'alert' : 'status'} className={`mt-2 min-h-6 text-sm leading-6 ${failed ? 'text-red-700 dark:text-red-300' : 'text-zinc-700 dark:text-zinc-300'}`}>
        {status === 'invalid' ? t(hoursBasis === 'month' ? 'invalidMonth' : 'invalid') : status === 'closed' ? t('periodClosed') : status === 'error' ? t('saveFailed') : ''}
      </p>
    </form>
  );
}
