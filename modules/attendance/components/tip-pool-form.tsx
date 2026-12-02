'use client';

import { useReducer, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import {
  buttonClass, checkboxClass, checkboxLabelClass, fieldClass, helpClass, labelClass, secondaryButtonClass,
} from '@/components/kit/form-kit';
import { parseKitchenBasisPoints, type TipGroup } from '@/modules/attendance/server/tip-split';
import type { TipCandidate, TipPreview } from '@/modules/attendance/server/tips';
import { MotionSurface, useDelayedPending } from './motion';

type Refusal = { error: string; people?: string[]; groups?: TipGroup[] };

/** What the form shows besides its inputs. Pure, so the rules about when Save is allowed are unit-tested. */
export type TipFormState = {
  preview: TipPreview | null;
  refusal: Refusal | null;
  busy: 'calculate' | 'save' | null;
  /** An input changed after a calculation, which is gone. */
  changed: boolean;
};

export type TipFormEvent =
  | { type: 'edit' }
  | { type: 'calculate' }
  | { type: 'calculated'; preview: TipPreview }
  | { type: 'save' }
  | { type: 'refused'; refusal: Refusal };

export const initialTipForm: TipFormState = { preview: null, refusal: null, busy: null, changed: false };

/**
 * Every transition drops the calculation unless it produced one: an input
 * change, a new calculation starting, and any refusal of a calculation or of
 * a save the data has moved on from. So the only calculation Save can ever
 * send is the one the server just answered for the inputs on screen.
 */
export function tipFormStep(state: TipFormState, event: TipFormEvent): TipFormState {
  switch (event.type) {
    case 'edit':
      return { ...state, preview: null, refusal: null, changed: state.changed || state.preview !== null };
    case 'calculate':
      return { preview: null, refusal: null, busy: 'calculate', changed: false };
    case 'calculated':
      return { ...state, preview: event.preview, busy: null };
    case 'save':
      return { ...state, refusal: null, busy: 'save' };
    case 'refused': {
      const keep = state.busy === 'save' && !['preview_stale', 'idempotency_conflict'].includes(event.refusal.error);
      return { ...state, preview: keep ? state.preview : null, refusal: event.refusal, busy: null };
    }
  }
}

export const tipFormCanSave = (state: TipFormState) =>
  state.preview !== null && state.preview.openEntries.length === 0 && state.busy === null;

/**
 * The tip split form (attendance spec §3b.7): a total, the kitchen share and
 * who was kitchen, then Calculate — the server computes the split — then Save.
 * Any change to an input drops the calculation and with it the save button's
 * permission, and takes a new idempotency key, so what is saved is always the
 * calculation on screen, saved at most once.
 */
export function TipPoolForm({ locationId, from, to, people, kitchenEmployeeIds, kitchenPercent, lastUsed, kioskLocation }: {
  locationId: string;
  from: string;
  to: string;
  people: TipCandidate[];
  kitchenEmployeeIds: string[];
  /** The prefilled share as typed, e.g. "20" or "12,5". */
  kitchenPercent: string;
  lastUsed: boolean;
  kioskLocation?: string;
}) {
  const t = useTranslations('OwnerTips');
  const locale = useLocale();
  const router = useRouter();
  const [total, setTotal] = useState('');
  const [percent, setPercent] = useState(kitchenPercent);
  const [kitchen, setKitchen] = useState(() => new Set(kitchenEmployeeIds));
  const [state, dispatch] = useReducer(tipFormStep, initialTipForm);
  const { preview, refusal, busy, changed } = state;
  const key = useRef<string>(crypto.randomUUID());
  const inFlight = useRef(false);
  const feedback = useRef<HTMLDivElement>(null);

  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
  const share = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
  const duration = (minutes: number) => {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return [...(h ? [t('hours', { h })] : []), ...(m || !h ? [t('minutes', { m })] : [])].join(' ');
  };
  const points = parseKitchenBasisPoints(percent);

  /** Every input change: the calculation on screen no longer describes the inputs. */
  const edit = () => {
    dispatch({ type: 'edit' });
    key.current = crypto.randomUUID();
  };

  const inputs = () => ({
    locationId, from, to, total, kitchenPercent: percent,
    kitchenEmployeeIds: people.filter((person) => kitchen.has(person.employeeId)).map((person) => person.employeeId),
  });

  async function post(endpoint: string, body: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown> | null }> {
    const response = await fetch(endpoint, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { ok: response.ok, status: response.status, data: await response.json().catch(() => null) };
  }

  const refuse = (status: number, data: Record<string, unknown> | null) => {
    const error = typeof data?.error === 'string' ? data.error
      : status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : 'unavailable';
    dispatch({ type: 'refused', refusal: { error, people: data?.people as string[] | undefined, groups: data?.groups as TipGroup[] | undefined } });
    requestAnimationFrame(() => feedback.current?.focus());
  };

  async function calculate() {
    if (inFlight.current) return;
    inFlight.current = true;
    dispatch({ type: 'calculate' });
    try {
      const result = await post('/api/owner/attendance/tips/preview', inputs());
      if (result.ok && result.data?.preview) {
        dispatch({ type: 'calculated', preview: result.data.preview as TipPreview });
        key.current = crypto.randomUUID();
        requestAnimationFrame(() => feedback.current?.focus());
      } else refuse(result.status, result.data);
    } catch {
      refuse(0, null);
    } finally {
      inFlight.current = false;
    }
  }

  async function save() {
    if (inFlight.current || !preview) return;
    inFlight.current = true;
    dispatch({ type: 'save' });
    try {
      const result = await post('/api/owner/attendance/tips', {
        ...inputs(), fingerprint: preview.fingerprint, idempotencyKey: key.current,
      });
      const pool = result.data?.pool as { id?: unknown } | undefined;
      if (result.ok && typeof pool?.id === 'string') {
        const next = new URLSearchParams({ saved: '1' });
        if (kioskLocation) next.set('kioskLocation', kioskLocation);
        router.push(`/owner/attendance/tips/${pool.id}?${next}`);
        // The pools list may be cached from before this one.
        router.refresh();
        return;
      }
      refuse(result.status, result.data);
      inFlight.current = false;
    } catch {
      refuse(0, null);
      inFlight.current = false;
    }
  }

  const message = (r: Refusal) => {
    if (r.error === 'group_without_hours') {
      return (r.groups ?? []).map((group) => t('error_group_without_hours', { group: t(`group_${group}`) })).join(' ');
    }
    if (r.error === 'open_entries') return t('error_open_entries', { names: (r.people ?? []).join(', ') });
    return t.has(`error_${r.error}`) ? t(`error_${r.error}`) : t('error_unavailable');
  };

  const pending = busy !== null;
  const showPending = useDelayedPending(pending);
  const canSave = tipFormCanSave(state);

  return (
    <form className="mt-6 space-y-8" onSubmit={(event) => { event.preventDefault(); void calculate(); }}>
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="grid gap-6 sm:grid-cols-2">
        <div className="space-y-2">
          <label className={labelClass} htmlFor="tip-total">{t('total')}</label>
          <input id="tip-total" name="total" inputMode="decimal" autoComplete="off" required disabled={pending}
            value={total} onChange={(event) => { setTotal(event.target.value); edit(); }}
            aria-describedby="tip-total-help" className={fieldClass} />
          <p id="tip-total-help" className={helpClass}>{t('totalHelp')}</p>
        </div>
        <div className="space-y-2">
          <label className={labelClass} htmlFor="tip-kitchen">{t('kitchenPercent')}</label>
          <input id="tip-kitchen" name="kitchenPercent" inputMode="decimal" autoComplete="off" required disabled={pending}
            value={percent} onChange={(event) => { setPercent(event.target.value); edit(); }}
            aria-describedby="tip-kitchen-help tip-staff-share" className={fieldClass} />
          <p id="tip-kitchen-help" className={helpClass}>{t(lastUsed ? 'kitchenLastUsed' : 'kitchenDefault')}</p>
          <p id="tip-staff-share" className="text-sm leading-6" aria-live="polite">
            {points === null ? t('staffShareUnknown') : t('staffShare', { percent: share.format((10_000 - points) / 10_000) })}
          </p>
        </div>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-base font-medium">{t('kitchenLegend')}</legend>
        <p className={helpClass}>{t('kitchenHelp')}</p>
        <ul className="divide-y divide-zinc-300 dark:divide-zinc-700">
          {people.map((person) => (
            <li key={person.employeeId} className="py-1">
              <label className={`${checkboxLabelClass} w-full`}>
                <input type="checkbox" className={checkboxClass} disabled={pending}
                  checked={kitchen.has(person.employeeId)}
                  onChange={(event) => {
                    const next = new Set(kitchen);
                    if (event.target.checked) next.add(person.employeeId);
                    else next.delete(person.employeeId);
                    setKitchen(next);
                    edit();
                  }} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{person.name}</span>
                <span className="shrink-0 text-sm text-zinc-600 tabular-nums dark:text-zinc-400">{duration(person.minutes)}</span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>

      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={pending} aria-busy={pending} className={preview ? secondaryButtonClass : buttonClass}>
          {t(showPending && busy === 'calculate' ? 'calculating' : 'calculate')}
        </button>
      </div>
      {changed && !preview && <MotionSurface><p className={helpClass}>{t('changed')}</p></MotionSurface>}

      <div ref={feedback} tabIndex={-1} className="space-y-6 focus:outline-none">
        {refusal && <MotionSurface key={message(refusal)}><p role="alert" className="text-sm leading-6 font-medium text-red-700 dark:text-red-300">{message(refusal)}</p></MotionSurface>}
        <p role="status" className="sr-only">{pending ? t(busy === 'save' ? 'saving' : 'calculating') : ''}</p>

        {preview && (
          <MotionSurface><section aria-labelledby="tip-result" className="space-y-6 border-t-2 border-accent pt-6">
            <h3 id="tip-result" className="text-lg font-medium">{t('resultTitle')}</h3>
            {(['kitchen', 'staff'] as const).map((group) => {
              const members = preview.people.filter((person) => person.group === group);
              const cents = group === 'kitchen' ? preview.kitchenCents : preview.staffCents;
              return (
                <div key={group} className="space-y-2">
                  <h4 className="text-base font-medium">{t(`group_${group}`)}</h4>
                  <p className="text-sm text-zinc-600 tabular-nums dark:text-zinc-400">
                    {t('groupSubtotal', { amount: money.format(cents / 100), percent: share.format(cents / preview.totalCents) })}
                  </p>
                  {members.length === 0
                    ? <p className={helpClass}>{t('groupEmpty')}</p>
                    : (
                      <ul className="divide-y divide-zinc-300 dark:divide-zinc-700">
                        {members.map((person) => (
                          <li key={person.employeeId} className="flex items-start justify-between gap-4 py-3">
                            <div className="min-w-0">
                              <p className="text-base [overflow-wrap:anywhere]">{person.name}</p>
                              <p className="text-sm text-zinc-600 tabular-nums dark:text-zinc-400">
                                {duration(person.minutes)} · {t('shareOfPool', { percent: share.format(person.amountCents / preview.totalCents) })}
                              </p>
                            </div>
                            <p className="shrink-0 text-base font-medium tabular-nums">{money.format(person.amountCents / 100)}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                </div>
              );
            })}
            <p className="flex justify-between gap-4 border-t border-zinc-300 pt-3 text-base font-medium tabular-nums dark:border-zinc-700">
              <span>{t('totalLabel')}</span><span>{money.format(preview.totalCents / 100)}</span>
            </p>
            {preview.openEntries.length > 0 && (
              <p className="text-sm leading-6 font-medium text-red-700 dark:text-red-300">
                {t('openWarning', { names: preview.openEntries.join(', ') })}
              </p>
            )}
            <div className="space-y-2">
              <button type="button" disabled={!canSave} onClick={() => void save()} className={buttonClass}
                aria-describedby={preview.openEntries.length > 0 ? 'tip-save-waits' : undefined}>
                {t(showPending && busy === 'save' ? 'saving' : 'save')}
              </button>
              {preview.openEntries.length > 0 && <p id="tip-save-waits" className={helpClass}>{t('saveWaits')}</p>}
            </div>
          </section></MotionSurface>
        )}
      </div>
    </form>
  );
}
