'use client';

import { useId, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { checkboxClass, checkboxLabelClass, fieldClass, labelClass, secondaryButtonClass, selectClass } from '@/components/kit/form-kit';

type Status = 'idle' | 'saving' | 'saved' | 'invalid' | 'error';

/** The Estonian tax profile as `modules/scheduling/server/payroll/net/et.ts` validates it. */
export type EtProfileValue = {
  taxFreeAllowance: boolean;
  allowanceMonthly: string | null;
  pensionAge: boolean;
  fundedPensionRate: 0 | 2 | 4 | 6;
  employeeUnemploymentInsurance: boolean;
  employerUnemploymentInsurance: boolean;
  minimumSocialTaxBase: boolean;
};

/** A new profile starts from the statutory defaults, and is stored only when the owner saves it. */
const fresh: EtProfileValue = {
  taxFreeAllowance: true, allowanceMonthly: null, pensionAge: false, fundedPensionRate: 2,
  employeeUnemploymentInsurance: true, employerUnemploymentInsurance: true, minimumSocialTaxBase: false,
};

function StatusLine({ status }: { status: Status }) {
  const t = useTranslations('OwnerPayroll');
  const n = useTranslations('NetPay');
  const failed = status === 'invalid' || status === 'error';
  return (
    <p role={failed ? 'alert' : 'status'}
      className={`min-h-6 w-full text-sm leading-6 ${failed ? 'text-red-700 dark:text-red-300' : 'text-zinc-700 dark:text-zinc-300'}`}>
      {status === 'saved' ? t('saved') : status === 'invalid' ? n('invalid') : status === 'error' ? t('saveFailed') : ''}
    </p>
  );
}

async function put(path: string, body: unknown): Promise<Status> {
  try {
    const response = await fetch(path, {
      method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return response.ok ? 'saved' : response.status === 400 ? 'invalid' : 'error';
  } catch {
    return 'error';
  }
}

/** The owner's opt-in: off, payroll is exactly the hours-and-gross export. */
export function NetPaySwitch({ enabled }: { enabled: boolean }) {
  const t = useTranslations('OwnerPayroll');
  const n = useTranslations('NetPay');
  const router = useRouter();
  const id = useId();
  const [checked, setChecked] = useState(enabled);
  const [status, setStatus] = useState<Status>('idle');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === 'saving') return;
    setStatus('saving');
    const result = await put('/api/owner/payroll/net-pay', { enabled: checked });
    setStatus(result);
    if (result === 'saved') router.refresh();
  }

  return (
    <form onSubmit={submit} aria-busy={status === 'saving'} className="mt-4 flex flex-wrap items-center gap-4">
      <label htmlFor={`${id}-on`} className={checkboxLabelClass}>
        <input id={`${id}-on`} type="checkbox" checked={checked} className={checkboxClass}
          onChange={(event) => { setChecked(event.target.checked); setStatus('idle'); }} />
        {n('switch')}
      </label>
      <button type="submit" disabled={status === 'saving'} className={secondaryButtonClass}>
        {t(status === 'saving' ? 'saving' : 'save')}
      </button>
      <StatusLine status={status} />
    </form>
  );
}

/** One employee's Estonian tax settings; removing them leaves the employee not estimated. */
export function EtTaxProfileForm({ employeeId, name, profile }: { employeeId: string; name: string; profile: EtProfileValue | null }) {
  const t = useTranslations('OwnerPayroll');
  const n = useTranslations('NetPay');
  const router = useRouter();
  const id = useId();
  const [value, setValue] = useState<EtProfileValue>(profile ?? fresh);
  const [allowance, setAllowance] = useState(profile?.allowanceMonthly ?? '');
  const [status, setStatus] = useState<Status>('idle');
  const change = (next: Partial<EtProfileValue>) => { setValue({ ...value, ...next }); setStatus('idle'); };

  async function save(body: { profile: EtProfileValue | null }) {
    if (status === 'saving') return;
    setStatus('saving');
    const result = await put(`/api/owner/payroll/employees/${employeeId}/tax-profile`, body);
    setStatus(result);
    if (result === 'saved') router.refresh();
  }

  const toggle = (key: 'taxFreeAllowance' | 'pensionAge' | 'employeeUnemploymentInsurance' | 'employerUnemploymentInsurance' | 'minimumSocialTaxBase') => (
    <label htmlFor={`${id}-${key}`} className={checkboxLabelClass}>
      <input id={`${id}-${key}`} type="checkbox" checked={value[key]} className={checkboxClass}
        onChange={(event) => change({ [key]: event.target.checked })} />
      {n(`field.${key}`)}
    </label>
  );

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save({ profile: { ...value, allowanceMonthly: allowance.trim() === '' ? null : allowance.trim() } });
      }}
      aria-busy={status === 'saving'} aria-labelledby={`${id}-name`} className="py-5">
      <p id={`${id}-name`} className="text-base font-medium [overflow-wrap:anywhere]">{name}</p>
      {!profile && <p className="mt-1 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{n('notSet')}</p>}
      <div className="mt-3 grid gap-x-6 gap-y-1 sm:grid-cols-2">
        {toggle('taxFreeAllowance')}
        {toggle('pensionAge')}
        {toggle('employeeUnemploymentInsurance')}
        {toggle('employerUnemploymentInsurance')}
        {toggle('minimumSocialTaxBase')}
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-4">
        <div className="w-56 space-y-2">
          <label htmlFor={`${id}-allowance`} className={labelClass}>{n('field.allowanceMonthly')}</label>
          <input id={`${id}-allowance`} inputMode="decimal" autoComplete="off" value={allowance} placeholder="—"
            disabled={!value.taxFreeAllowance}
            onChange={(event) => { setAllowance(event.target.value); setStatus('idle'); }}
            className={`${fieldClass} font-mono tabular-nums`} />
        </div>
        <div className="w-56 space-y-2">
          <label htmlFor={`${id}-pension`} className={labelClass}>{n('field.fundedPensionRate')}</label>
          <select id={`${id}-pension`} value={value.fundedPensionRate} className={selectClass}
            onChange={(event) => change({ fundedPensionRate: Number(event.target.value) as EtProfileValue['fundedPensionRate'] })}>
            {([0, 2, 4, 6] as const).map((rate) => (
              <option key={rate} value={rate}>{rate === 0 ? n('pensionNone') : n('pensionRate', { rate })}</option>
            ))}
          </select>
        </div>
        <button type="submit" disabled={status === 'saving'} className={secondaryButtonClass}>
          {t(status === 'saving' ? 'saving' : 'save')}
        </button>
        {profile && (
          <button type="button" disabled={status === 'saving'} className={secondaryButtonClass} onClick={() => void save({ profile: null })}>
            {n('remove')}
          </button>
        )}
      </div>
      <StatusLine status={status} />
    </form>
  );
}
