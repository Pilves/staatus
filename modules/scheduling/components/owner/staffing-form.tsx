'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { usePanel, usePanelDirty, usePanelPending } from '@/components/kit/panel';
import { useRequestsStage } from '@/components/kit/native/requests-stage';
import {
  buttonClass, checkboxClass, checkboxLabelClass, fieldClass, helpClass, labelClass, secondaryButtonClass,
  selectClass, useFormSubmit, type FormSubmitError,
} from '../../../../components/kit/form-kit';
import { StaffingRetimeOffer, type StaffingRetimeOfferProps } from './staffing-retime-offer';

type Role = { id: string; name: string };
type Retime = Omit<StaffingRetimeOfferProps, 'locationId' | 'onDone'>;
export type Target = {
  id: string; roleId: string; weekday: number; startTime: string; endTime: string;
  headcount: number; effectiveFrom: string | null; effectiveTo: string | null;
};

const weekdays = [1, 2, 3, 4, 5, 6, 7];

/** The refusals the staffing POST gives, in the form's own message keys. */
function refusal(status: number, code: unknown): FormSubmitError {
  if (code === 'overlapping_window') return 'overlappingWindow';
  if (code === 'unknown_role') return 'unknownRole';
  return status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : status === 404 ? 'notFound'
    : status === 400 ? 'invalidRequest' : 'unavailable';
}
const errorClass = 'text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300';

/** Disable immediately, but only show progress after the shared delay. */
function useVisibleBusy(busy: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!busy) { setVisible(false); return; }
    const token = getComputedStyle(document.documentElement).getPropertyValue('--motion-loading-delay').trim();
    const amount = Number.parseFloat(token);
    const delay = Number.isFinite(amount) && amount > 0 ? (token.endsWith('ms') ? amount : token.endsWith('s') ? amount * 1000 : 150) : 150;
    const timer = window.setTimeout(() => setVisible(true), delay);
    return () => window.clearTimeout(timer);
  }, [busy]);
  return busy && visible;
}

/** One staffing POST: `reason` is null when it saved, and `targets` is the location's targets after it. */
async function post(locationId: string, body: unknown): Promise<{ reason: FormSubmitError | null; targets?: Target[] }> {
  try {
    const response = await fetch(`/api/owner/locations/${encodeURIComponent(locationId)}/staffing`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => null) as { error?: unknown; staffing?: { targets?: Target[] } } | null;
    if (!response.ok || !result?.staffing) return { reason: refusal(response.status, result?.error) };
    return { reason: null, targets: result.staffing.targets };
  } catch {
    return { reason: 'unavailable' };
  }
}

type DayResult = { saved: number[]; removed: number[]; failed: Map<FormSubmitError, number[]> };

/** Which days saved, which were removed and which were not, each refusal with its reason. */
function DayResults({ result, feedback }: { result: DayResult; feedback: RefObject<HTMLDivElement | null> }) {
  const t = useTranslations('OwnerStaffing');
  const dayList = (list: number[]) => list.map((day) => t(`weekday${day}`)).join(', ');
  return (
    <div ref={feedback} tabIndex={-1} role="alert" className={`${errorClass} space-y-1`}>
      {result.saved.length > 0 && <p className="text-zinc-700 dark:text-zinc-300">{t('savedDays', { days: dayList(result.saved) })}</p>}
      {result.removed.length > 0 && <p className="text-zinc-700 dark:text-zinc-300">{t('removedDays', { days: dayList(result.removed) })}</p>}
      {[...result.failed].map(([reason, list]) => (
        <p key={reason}>{t('failedDays', { days: dayList(list) })} {t(reason)}</p>
      ))}
    </div>
  );
}

/**
 * "Add a window": one role and time window on as many
 * weekdays as are ticked. A target is one weekday, so this sends the existing
 * POST once per day, in order; if any day is refused, the days that were saved
 * and the ones that were not are both named, each refusal with its reason, and
 * the panel stays open with only the refused days still ticked. Its own fetch
 * rather than `useFormSubmit`, which keeps one error and clears it on the next
 * request — the reason for Saturday would be gone by the time Sunday saved.
 */
export function AddWindowForm({ locationId, roles }: { locationId: string; roles: Role[] }) {
  useRequestsStage(true);
  const t = useTranslations('OwnerStaffing');
  const id = useId();
  const { close } = usePanel();
  const router = useRouter();
  const feedback = useRef<HTMLDivElement>(null);
  const [values, setValues] = useState({
    roleId: roles[0]?.id ?? '', startTime: '09:00', endTime: '17:00', headcount: '1', effectiveFrom: '', effectiveTo: '',
  });
  const [days, setDays] = useState<number[]>([]);
  const [result, setResult] = useState<DayResult | null>(null);
  const [busy, setBusy] = useState(false);
  const visibleBusy = useVisibleBusy(busy);
  const submitting = useRef(false);
  const setPanelPending = usePanelPending();
  const [settled, setSettled] = useState(0);
  useLayoutEffect(() => {
    if (settled) { submitting.current = false; setPanelPending(false); }
  }, [settled, setPanelPending]);
  usePanelDirty(days.length > 0 || values.roleId !== (roles[0]?.id ?? '')
    || values.startTime !== '09:00' || values.endTime !== '17:00' || values.headcount !== '1'
    || !!values.effectiveFrom || !!values.effectiveTo);
  useEffect(() => { if (result) feedback.current?.focus(); }, [result]);
  const every = days.length === weekdays.length;

  function set<K extends keyof typeof values>(key: K, value: string) {
    setValues((current) => ({ ...current, [key]: value }));
    setResult(null);
  }

  function toggle(day: number, on: boolean) {
    setDays((current) => (on ? [...current, day].sort() : current.filter((d) => d !== day)));
    setResult(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (days.length === 0 || submitting.current) return;
    submitting.current = true;
    setPanelPending(true);
    setBusy(true);
    try {
      setResult(null);
      const saved: number[] = [];
      const failed = new Map<FormSubmitError, number[]>();
      for (const weekday of days) {
        const { reason } = await post(locationId, {
          id: null,
          roleId: values.roleId,
          weekday,
          startTime: values.startTime,
          endTime: values.endTime,
          headcount: Number(values.headcount),
          effectiveFrom: values.effectiveFrom || null,
          effectiveTo: values.effectiveTo || null,
        });
        if (reason === null) saved.push(weekday);
        else failed.set(reason, [...(failed.get(reason) ?? []), weekday]);
      }
      if (saved.length > 0) router.refresh();
      if (failed.size === 0) {
        close();
        return;
      }
      // A retry sends only what is still missing.
      setDays([...failed.values()].flat().sort());
      setResult({ saved, removed: [], failed });
    } finally {
      setBusy(false);
      setSettled(value => value + 1);
    }
  }

  if (roles.length === 0) return <p className={helpClass}>{t('noRoles')}</p>;

  return (
    <form onSubmit={submit} aria-busy={busy} className="space-y-5">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      {/* One role is no choice (P6). */}
      {roles.length > 1 && (
        <div className="space-y-2">
          <label htmlFor={`${id}-role`} className={labelClass}>{t('role')}</label>
          <select id={`${id}-role`} required disabled={busy} value={values.roleId} className={selectClass}
            onChange={(event) => set('roleId', event.target.value)}>
            {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
          </select>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <label htmlFor={`${id}-start`} className={labelClass}>{t('startTime')}</label>
          <input id={`${id}-start`} type="time" required disabled={busy} value={values.startTime}
            className={`${fieldClass} font-mono tabular-nums`} onChange={(event) => set('startTime', event.target.value)} />
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-end`} className={labelClass}>{t('endTime')}</label>
          <input id={`${id}-end`} type="time" required disabled={busy} value={values.endTime}
            className={`${fieldClass} font-mono tabular-nums`} onChange={(event) => set('endTime', event.target.value)} />
        </div>
      </div>
      <div className="space-y-2">
        <label htmlFor={`${id}-headcount`} className={labelClass}>{t('headcount')}</label>
        <input id={`${id}-headcount`} type="number" inputMode="numeric" required min={1} max={999} step={1}
          disabled={busy} value={values.headcount} className={`${fieldClass} w-28`}
          onChange={(event) => set('headcount', event.target.value)} />
      </div>
      <fieldset className="space-y-1">
        <legend className={`${labelClass} mb-2`}>{t('days')}</legend>
        <label className={`${checkboxLabelClass} font-medium`}>
          <input type="checkbox" className={checkboxClass} disabled={busy} checked={every}
            onChange={(event) => { setDays(event.target.checked ? weekdays : []); setResult(null); }} />
          {t('everyDay')}
        </label>
        <div className="flex flex-wrap gap-2 pb-2">
          <button type="button" disabled={busy} className={secondaryButtonClass} onClick={() => { setDays([1, 2, 3, 4, 5]); setResult(null); }}>{t('weekdaysPreset')}</button>
          <button type="button" disabled={busy} className={secondaryButtonClass} onClick={() => { setDays([6, 7]); setResult(null); }}>{t('weekendPreset')}</button>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {weekdays.map((day) => (
            <label key={day} className={`${checkboxLabelClass} rounded-md border border-zinc-300 px-3 has-[:checked]:border-accent has-[:checked]:bg-zinc-100 dark:border-zinc-700 dark:has-[:checked]:bg-zinc-800`}>
              <input type="checkbox" className={checkboxClass} disabled={busy} checked={days.includes(day)}
                onChange={(event) => toggle(day, event.target.checked)} />
              {t(`weekday${day}`)}
            </label>
          ))}
        </div>
      </fieldset>
      {/* A seasonal override is the exception, so its dates wait behind a click. */}
      <details className="text-sm" open={Boolean(values.effectiveFrom || values.effectiveTo)}>
        <summary className="inline-flex min-h-11 cursor-pointer touch-manipulation items-center font-medium underline decoration-accent underline-offset-4">
          {t('onlySeason')}
        </summary>
        <div className="mt-2 grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <label htmlFor={`${id}-from`} className={labelClass}>{t('effectiveFrom')}</label>
            <input id={`${id}-from`} type="date" disabled={busy} required={Boolean(values.effectiveTo)}
              value={values.effectiveFrom} className={fieldClass} onChange={(event) => set('effectiveFrom', event.target.value)} />
          </div>
          <div className="space-y-2">
            <label htmlFor={`${id}-to`} className={labelClass}>{t('effectiveTo')}</label>
            <input id={`${id}-to`} type="date" disabled={busy} required={Boolean(values.effectiveFrom)}
              min={values.effectiveFrom || undefined} value={values.effectiveTo} className={fieldClass}
              onChange={(event) => set('effectiveTo', event.target.value)} />
          </div>
        </div>
      </details>
      {result && <DayResults result={result} feedback={feedback} />}
      <p role="status" className="sr-only">{busy ? t('saving') : ''}</p>
      <button type="submit" disabled={busy || days.length === 0} aria-busy={busy} className={buttonClass}>
        {visibleBusy ? t('saving') : t('addDays', { count: days.length })}
      </button>
    </form>
  );
}

export type WindowStep = { weekday: number; remove: boolean; body: Record<string, unknown> };

/**
 * What saving a row sends, in weekday order: a ticked day the row already has
 * is updated in place (skipped when nothing about it changes), a ticked day it
 * lacks is created, and an unticked day it has is removed. Each day keeps its
 * own headcount unless `headcountChanged`. The server's overlap check compares
 * only the same role and weekday, and excludes the target being updated, so
 * moving a row's times day by day never collides with itself.
 */
export function windowSteps(
  row: Target[], ticked: number[],
  values: { startTime: string; endTime: string; headcount: number; headcountChanged: boolean },
): WindowStep[] {
  const roleId = row[0]?.roleId;
  const steps: WindowStep[] = [];
  for (const weekday of weekdays) {
    const target = row.find((item) => item.weekday === weekday);
    if (!ticked.includes(weekday)) {
      if (target) steps.push({ weekday, remove: true, body: { removeId: target.id } });
      continue;
    }
    const headcount = target && !values.headcountChanged ? target.headcount : values.headcount;
    if (target && target.startTime === values.startTime && target.endTime === values.endTime && target.headcount === headcount) continue;
    steps.push({
      weekday, remove: false,
      body: {
        id: target?.id ?? null, roleId, weekday, startTime: values.startTime, endTime: values.endTime, headcount,
        effectiveFrom: null, effectiveTo: null,
      },
    });
  }
  return steps;
}

/**
 * A whole row — one role and time window across its weekdays — opened from its
 * row header (`?window=<id>`), so moving a window by 15 minutes is one save
 * instead of one per day. Like `AddWindowForm`, it sends the staffing POST per
 * day in order and names the days that saved and the ones that did not. A
 * removal is named and confirmed before anything is sent.
 *
 * The form works from its own copy of the row, updated as each day saves, so a
 * retry sends only what is still different. The ticks are the row's days, so
 * they stay as they are after a failure. The page is refreshed when the panel
 * closes rather than after each save: a refresh regroups the rows, and the one
 * this panel belongs to could change or disappear while its result is shown.
 */
export function EditWindowForm({ locationId, targets, addDay }: { locationId: string; targets: Target[]; addDay?: number }) {
  useRequestsStage(true);
  const t = useTranslations('OwnerStaffing');
  const id = useId();
  const { close } = usePanel();
  const router = useRouter();
  const setPanelPending = usePanelPending();
  const feedback = useRef<HTMLDivElement>(null);
  const [row, setRow] = useState(targets);
  const [values, setValues] = useState({
    startTime: targets[0].startTime, endTime: targets[0].endTime, headcount: String(targets[0].headcount),
  });
  const [headcountChanged, setHeadcountChanged] = useState(false);
  const [days, setDays] = useState(() => [...new Set([...targets.map((target) => target.weekday), ...(addDay !== undefined && weekdays.includes(addDay) ? [addDay] : [])])].sort());
  const [result, setResult] = useState<DayResult | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const visibleBusy = useVisibleBusy(busy);
  const [retime, setRetime] = useState<Retime | null>(null);
  const saved = useRef(false);
  const steps = windowSteps(row, days, { ...values, headcount: Number(values.headcount), headcountChanged });
  const removals = steps.filter((step) => step.remove).map((step) => step.weekday);
  usePanelDirty(steps.length > 0);
  useEffect(() => { if (result) feedback.current?.focus(); }, [result]);
  useEffect(() => () => { if (saved.current) router.refresh(); }, [router]);
  const every = days.length === weekdays.length;
  const mixed = new Set(row.map((target) => target.headcount)).size > 1;
  const dayList = (list: number[]) => list.map((day) => t(`weekday${day}`)).join(', ');

  function changed() {
    setResult(null);
    setConfirming(false);
  }

  function set<K extends keyof typeof values>(key: K, value: string) {
    setValues((current) => ({ ...current, [key]: value }));
    if (key === 'headcount') setHeadcountChanged(true);
    changed();
  }

  function toggle(day: number, on: boolean) {
    setDays((current) => (on ? [...current, day].sort() : current.filter((d) => d !== day)));
    changed();
  }

  async function save() {
    if (steps.length === 0 || busy) return;
    setBusy(true);
    setPanelPending(true);
    setResult(null);
    setConfirming(false);
    const next = new Map(row.map((target) => [target.weekday, target]));
    const done: DayResult = { saved: [], removed: [], failed: new Map() };
    for (const step of steps) {
      const { reason, targets: after } = await post(locationId, step.body);
      if (reason !== null) {
        done.failed.set(reason, [...(done.failed.get(reason) ?? []), step.weekday]);
        continue;
      }
      saved.current = true;
      if (step.remove) {
        next.delete(step.weekday);
        done.removed.push(step.weekday);
        continue;
      }
      // The day as the server now holds it, with its id when it was just created.
      const stored = after?.find((target) => target.roleId === step.body.roleId && target.weekday === step.weekday
        && target.startTime === step.body.startTime && target.endTime === step.body.endTime && target.effectiveFrom === null);
      if (stored) next.set(step.weekday, stored);
      done.saved.push(step.weekday);
    }
    setBusy(false);
    setPanelPending(false);
    setRow([...next.values()]);
    if (done.failed.size === 0) {
      // Days the row already had and kept may still have shifts at the old times.
      const from = { start: targets[0].startTime, end: targets[0].endTime };
      const kept = targets.map((target) => target.weekday).filter((day) => days.includes(day));
      if (kept.length > 0 && (from.start !== values.startTime || from.end !== values.endTime)) {
        setRetime({ roleId: targets[0].roleId, weekdays: kept, from, to: { start: values.startTime, end: values.endTime } });
      } else close();
      return;
    }
    setResult(done);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (removals.length > 0 && !confirming) setConfirming(true);
    else void save();
  }

  if (retime) return <StaffingRetimeOffer locationId={locationId} {...retime} onDone={close} />;

  return (
    <form onSubmit={submit} aria-busy={busy} className="space-y-5">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <label htmlFor={`${id}-start`} className={labelClass}>{t('startTime')}</label>
          <input id={`${id}-start`} type="time" required disabled={busy} value={values.startTime}
            className={`${fieldClass} font-mono tabular-nums`} onChange={(event) => set('startTime', event.target.value)} />
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-end`} className={labelClass}>{t('endTime')}</label>
          <input id={`${id}-end`} type="time" required disabled={busy} value={values.endTime}
            className={`${fieldClass} font-mono tabular-nums`} onChange={(event) => set('endTime', event.target.value)} />
        </div>
      </div>
      <div className="space-y-2">
        <label htmlFor={`${id}-headcount`} className={labelClass}>{t('headcount')}</label>
        <input id={`${id}-headcount`} type="number" inputMode="numeric" required min={1} max={999} step={1}
          disabled={busy} value={values.headcount} className={`${fieldClass} w-28`}
          aria-describedby={mixed ? `${id}-headcount-help` : undefined}
          onChange={(event) => set('headcount', event.target.value)} />
        {mixed && <p id={`${id}-headcount-help`} className={helpClass}>{t('headcountMixed')}</p>}
      </div>
      <fieldset className="space-y-1">
        <legend className={`${labelClass} mb-2`}>{t('days')}</legend>
        <label className={`${checkboxLabelClass} font-medium`}>
          <input type="checkbox" className={checkboxClass} disabled={busy} checked={every}
            onChange={(event) => { setDays(event.target.checked ? weekdays : []); changed(); }} />
          {t('everyDay')}
        </label>
        <div className="grid grid-cols-2 gap-x-3 sm:grid-cols-3">
          {weekdays.map((day) => (
            <label key={day} className={checkboxLabelClass}>
              <input type="checkbox" className={checkboxClass} disabled={busy} checked={days.includes(day)}
                onChange={(event) => toggle(day, event.target.checked)} />
              {t(`weekday${day}`)}
            </label>
          ))}
        </div>
      </fieldset>
      {result && <DayResults result={result} feedback={feedback} />}
      <p role="status" className="sr-only">{busy ? t('saving') : ''}</p>
      {confirming
        ? (
          <div className="space-y-3">
            <p className="text-sm font-medium">{t('removeDaysQuestion', { days: dayList(removals) })}</p>
            <div className="flex flex-wrap gap-3">
              <button type="submit" disabled={busy} className={`${secondaryButtonClass} text-red-700 dark:text-red-300`}>
                {visibleBusy ? t('saving') : t('removeDaysConfirm')}
              </button>
              <button type="button" disabled={busy} autoFocus className={secondaryButtonClass} onClick={() => setConfirming(false)}>
                {t('removeCancel')}
              </button>
            </div>
          </div>
        )
        : steps.length > 0 || busy ? (
          <button type="submit" disabled={busy} aria-busy={busy} className={buttonClass}>
            {visibleBusy ? t('saving') : t('update')}
          </button>
        ) : null}
    </form>
  );
}

/**
 * One target, opened from its cell. Role and weekday are the title; the rest
 * is editable, and Remove asks once before it removes.
 */
export function EditTargetForm({ locationId, target }: { locationId: string; target: Target }) {
  useRequestsStage(true);
  const t = useTranslations('OwnerStaffing');
  const id = useId();
  const { close } = usePanel();
  const { pending, error, feedback, send, clear } = useFormSubmit();
  const setPanelPending = usePanelPending();
  const submitting = useRef(false);
  const [settled, setSettled] = useState(0);
  useLayoutEffect(() => {
    if (settled) { submitting.current = false; setPanelPending(false); }
  }, [settled, setPanelPending]);
  const [values, setValues] = useState({
    startTime: target.startTime, endTime: target.endTime, headcount: String(target.headcount),
    effectiveFrom: target.effectiveFrom ?? '', effectiveTo: target.effectiveTo ?? '',
  });
  const [confirming, setConfirming] = useState(false);
  const [retime, setRetime] = useState<Retime | null>(null);
  const dirty = values.startTime !== target.startTime || values.endTime !== target.endTime
    || values.headcount !== String(target.headcount)
    || values.effectiveFrom !== (target.effectiveFrom ?? '') || values.effectiveTo !== (target.effectiveTo ?? '');
  usePanelDirty(dirty);
  const endpoint = `/api/owner/locations/${encodeURIComponent(locationId)}/staffing`;
  const seasonal = target.effectiveFrom !== null;

  function set<K extends keyof typeof values>(key: K, value: string) {
    setValues((current) => ({ ...current, [key]: value }));
    clear();
  }

  async function guardedSend(body: unknown, onSuccess: () => void) {
    if (submitting.current) return;
    submitting.current = true;
    setPanelPending(true);
    try { await send(endpoint, body, 'staffing', onSuccess); }
    finally { setSettled(value => value + 1); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await guardedSend({
      id: target.id,
      roleId: target.roleId,
      weekday: target.weekday,
      startTime: values.startTime,
      endTime: values.endTime,
      headcount: Number(values.headcount),
      effectiveFrom: seasonal ? values.effectiveFrom : null,
      effectiveTo: seasonal ? values.effectiveTo : null,
    }, () => {
      // Shifts already planned at the old times can follow the new ones; seasonal windows are not offered.
      if (seasonal || (values.startTime === target.startTime && values.endTime === target.endTime)) close();
      else setRetime({
        roleId: target.roleId, weekdays: [target.weekday],
        from: { start: target.startTime, end: target.endTime }, to: { start: values.startTime, end: values.endTime },
      });
    });
  }

  if (retime) return <StaffingRetimeOffer locationId={locationId} {...retime} onDone={close} />;

  return (
    <form onSubmit={submit} aria-busy={pending} className="space-y-5">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2">
          <label htmlFor={`${id}-start`} className={labelClass}>{t('startTime')}</label>
          <input id={`${id}-start`} type="time" required disabled={pending} value={values.startTime}
            className={`${fieldClass} font-mono tabular-nums`} onChange={(event) => set('startTime', event.target.value)} />
        </div>
        <div className="space-y-2">
          <label htmlFor={`${id}-end`} className={labelClass}>{t('endTime')}</label>
          <input id={`${id}-end`} type="time" required disabled={pending} value={values.endTime}
            className={`${fieldClass} font-mono tabular-nums`} onChange={(event) => set('endTime', event.target.value)} />
        </div>
      </div>
      <div className="space-y-2">
        <label htmlFor={`${id}-headcount`} className={labelClass}>{t('headcount')}</label>
        <input id={`${id}-headcount`} type="number" inputMode="numeric" required min={1} max={999} step={1}
          disabled={pending} value={values.headcount} className={`${fieldClass} w-28`}
          onChange={(event) => set('headcount', event.target.value)} />
      </div>
      {seasonal && (
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <label htmlFor={`${id}-from`} className={labelClass}>{t('effectiveFrom')}</label>
            <input id={`${id}-from`} type="date" required disabled={pending} value={values.effectiveFrom}
              className={fieldClass} onChange={(event) => set('effectiveFrom', event.target.value)} />
          </div>
          <div className="space-y-2">
            <label htmlFor={`${id}-to`} className={labelClass}>{t('effectiveTo')}</label>
            <input id={`${id}-to`} type="date" required disabled={pending} min={values.effectiveFrom || undefined}
              value={values.effectiveTo} className={fieldClass} onChange={(event) => set('effectiveTo', event.target.value)} />
          </div>
        </div>
      )}
      {error && <p ref={feedback} tabIndex={-1} role="alert" className={errorClass}>{t(error)}</p>}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      {confirming
        ? (
          <div className="space-y-3">
            <p className="text-sm font-medium">{t('removeQuestion')}</p>
            <div className="flex flex-wrap gap-3">
              <button type="button" disabled={pending} className={`${secondaryButtonClass} text-red-700 dark:text-red-300`}
                onClick={() => void guardedSend({ removeId: target.id }, close)}>
                {t('removeConfirm')}
              </button>
              <button type="button" disabled={pending} autoFocus className={secondaryButtonClass} onClick={() => setConfirming(false)}>
                {t('removeCancel')}
              </button>
            </div>
          </div>
        )
        : (
          <div className="flex flex-wrap gap-3">
            {(dirty || pending) && <button type="submit" disabled={pending} aria-busy={pending} className={buttonClass}>{t(pending ? 'saving' : 'update')}</button>}
            <button type="button" disabled={pending} className={secondaryButtonClass} onClick={() => { setConfirming(true); clear(); }}>
              {t('removeTarget')}
            </button>
          </div>
        )}
    </form>
  );
}
