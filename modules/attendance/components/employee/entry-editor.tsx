'use client';

import { useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { buttonClass, fieldClass, labelClass, secondaryButtonClass } from '@/components/kit/form-kit';
import { fromLocal } from '@/modules/scheduling/rules/zoned';
import { MotionSurface, useActionFocus, useDelayedPending } from '../motion';

function instant(value: string, zone: string) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value);
  return match ? fromLocal(match[1], Number(match[2]) * 60 + Number(match[3]), zone).toISOString() : null;
}

/** With `missing`, `id` is a shift with no entry and saving adds one at the shift's times or the ones typed (ADR 0054 amendment). */
export function EmployeeEntryEditor({ id, start, end, timeZone, context, missing = false }: { id: string; start: string; end: string | null; timeZone: string; context: string; missing?: boolean }) {
  const t = useTranslations('EmployeeClockEdit');
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState(end ?? '');
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const showPending = useDelayedPending(pending);
  const [error, setError] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const startInput = useRef<HTMLInputElement>(null);
  const restoreFocus = useActionFocus(root, editButton);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const clockedInAt = instant(from, timeZone), clockedOutAt = end === null ? null : instant(to, timeZone);
    if (!clockedInAt || (end !== null && !clockedOutAt)) { setError('invalid_request'); return; }
    setPending(true); setError('');
    try {
      const payload = missing ? { shiftId: id, clockedInAt, clockedOutAt, reason } : { ...(from !== start ? { clockedInAt } : {}), ...(end !== null && to !== end ? { clockedOutAt } : {}), reason };
      const response = await fetch(missing ? '/api/employee/me/attendance/entries' : `/api/employee/me/attendance/entries/${id}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (!response.ok) { const body = await response.json(); setError(body.error ?? 'unavailable'); return; }
      restoreFocus(); setEditing(false); setReason(''); router.refresh();
    } catch { setError('unavailable'); } finally { setPending(false); }
  }
  return <div ref={root}>{!editing ? <MotionSurface key="closed"><button ref={editButton} type="button" aria-label={`${t(missing ? 'add' : 'edit')} · ${context}`} className={secondaryButtonClass} onClick={() => { flushSync(() => { setFrom(start); setTo(end ?? ''); setEditing(true); }); startInput.current?.focus(); }}>{t(missing ? 'add' : 'edit')}</button></MotionSurface> : <MotionSurface key="editing"><form onSubmit={submit} className="mt-3 space-y-3" aria-busy={pending}>
    <label className="block space-y-1"><span className={labelClass}>{t('start')}</span><input ref={startInput} type="datetime-local" className={fieldClass} required value={from} disabled={pending} onChange={event => setFrom(event.target.value)} /></label>
    {end !== null && <label className="block space-y-1"><span className={labelClass}>{t('end')}</span><input type="datetime-local" className={fieldClass} required value={to} disabled={pending} onChange={event => setTo(event.target.value)} /></label>}
    <label className="block space-y-1"><span className={labelClass}>{t('reason')}</span><textarea className={fieldClass} required maxLength={500} value={reason} disabled={pending} onChange={event => setReason(event.target.value)} /></label>
    {error && <MotionSurface key={error}><p role="alert" className="text-sm text-red-700 dark:text-red-300">{t.has(error) ? t(error) : t('unavailable')}</p></MotionSurface>}
    <div className="flex flex-wrap gap-3">{(pending || missing || from !== start || to !== (end ?? '')) && <MotionSurface><button className={buttonClass} disabled={pending} type="submit">{t(showPending ? 'saving' : 'save')}</button></MotionSurface>}<button className={secondaryButtonClass} disabled={pending} type="button" onClick={() => { flushSync(() => { setEditing(false); setError(''); }); editButton.current?.focus(); }}>{t('cancel')}</button></div>
  </form></MotionSurface>}</div>;
}
