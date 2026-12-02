'use client';

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { usePanelPending } from '@/components/kit/panel';
import { buttonClass, helpClass, secondaryButtonClass } from '@/components/kit/form-kit';
import type { StaffingRetimePreview, StaffingRetimeResult } from '../../server/staffing-retime';

type TimeWindow = { start: string; end: string };

/**
 * Shown after a staffing window's times change. `weekdays` are ISO
 * (1 = Monday … 7 = Sunday); times are `HH:MM` local to the business.
 * `onDone` runs when nothing is left to decide: the check found no matching
 * shift at all, the owner chose Leave as is, or the owner pressed Done.
 */
export type StaffingRetimeOfferProps = {
  locationId: string;
  roleId: string;
  weekdays: number[];
  from: TimeWindow;
  to: TimeWindow;
  onDone?: () => void;
};

type View = {
  request: string;
  preview?: StaffingRetimePreview;
  result?: StaffingRetimeResult;
  error?: 'check' | 'busy' | 'failed';
  closed?: boolean;
};

async function post(locationId: string, action: 'preview' | 'apply', request: string) {
  const response = await fetch(`/api/owner/locations/${encodeURIComponent(locationId)}/staffing/retime`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...JSON.parse(request) }),
  });
  const body = await response.json().catch(() => null) as
    { preview?: StaffingRetimePreview; result?: StaffingRetimeResult; error?: string } | null;
  return { ok: response.ok, body };
}

const linkClass = 'inline-flex min-h-11 items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

/**
 * Offers to move the unpublished shifts that still use a staffing window's old
 * times. Nothing moves until the owner confirms; published days are only
 * pointed at, because they change through Schedule and publish (§3.1).
 */
export function StaffingRetimeOffer({ locationId, roleId, weekdays, from, to, onDone }: StaffingRetimeOfferProps) {
  const t = useTranslations('StaffingRetime');
  const router = useRouter();
  const format = useFormatter();
  // One string, so a new array or object with the same values is the same request.
  const request = JSON.stringify({ roleId, weekdays, from, to });
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const setPanelPending = usePanelPending();
  const [settled, setSettled] = useState(0);
  useLayoutEffect(() => {
    if (settled) { submitting.current = false; setPanelPending(false); }
  }, [settled, setPanelPending]);
  const feedback = useRef<HTMLDivElement>(null);
  const checked = useEffectEvent((preview: StaffingRetimePreview) => {
    if (!preview.shifts && !preview.published) onDone?.();
  });

  useEffect(() => {
    let live = true;
    post(locationId, 'preview', request).then(({ body }) => {
      if (!live) return;
      setView(body?.preview ? { request, preview: body.preview } : { request, error: 'check' });
      if (body?.preview) checked(body.preview);
    }, () => { if (live) setView({ request, error: 'check' }); });
    return () => { live = false; };
  }, [locationId, request]);

  // After Move, the outcome takes focus: the button that had it is gone or disabled.
  useEffect(() => {
    if (view?.result || view?.error === 'busy' || view?.error === 'failed') feedback.current?.focus();
  }, [view]);

  const current = view?.request === request ? view : null;
  if (!current || current.closed) return null;
  const { preview, result, error } = current;
  const schedule = `/owner/periods?venue=${encodeURIComponent(locationId)}`;
  const span = (w: TimeWindow) => `${w.start}–${w.end}`;
  const day = (date: string) => format.dateTime(new Date(`${date}T12:00:00Z`), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const dayList = (dates: string[]) => {
    const shown = dates.slice(0, 5).map(day).join(', ');
    return dates.length > 5 ? t('moreDates', { list: shown, count: dates.length - 5 }) : shown;
  };
  const leave = () => { setView({ ...current, closed: true }); onDone?.(); };
  const scheduleLink = <Link href={schedule} className={linkClass}>{t('openSchedule')}</Link>;
  const publishedNote = (count: number) => count > 0 && (
    <p className={helpClass}>{t('published', { count, from: span(from) })} {scheduleLink}</p>
  );
  const done = onDone && <button type="button" className={secondaryButtonClass} onClick={leave}>{t('done')}</button>;

  async function apply() {
    if (submitting.current) return;
    submitting.current = true;
    setPanelPending(true);
    setBusy(true);
    try {
      const { body } = await post(locationId, 'apply', request);
      setView(body?.result
        ? { request, preview, result: body.result }
        : { request, preview, error: body?.error === 'calendar_busy' ? 'busy' : 'failed' });
      // The moved shifts are on Schedule, which the nav may hold from before.
      if (body?.result) router.refresh();
    } catch {
      setView({ request, preview, error: 'failed' });
    } finally {
      setBusy(false);
      setSettled(value => value + 1);
    }
  }

  if (error === 'check') return <p role="alert" className={helpClass}>{t('checkFailed')} {scheduleLink}</p>;
  if (!preview) return null;
  if (!preview.shifts && !preview.published) return null;

  if (result) {
    return (
      <div ref={feedback} tabIndex={-1} role="status" className="space-y-3 focus:outline-none">
        <p className="text-sm leading-6">
          {t('moved', { count: result.moved, to: span(to) })}{result.moved > 0 && <> {t('publishHint')}</>}
        </p>
        {result.skipped.length > 0 && (
          <div className="text-sm leading-6">
            <p>{t('skipped', { count: result.skipped.length, from: span(from) })}</p>
            <ul className="mt-1 list-disc pl-5">
              {result.skipped.map((s, index) => <li key={index}>{t('skippedItem', { date: day(s.date), person: s.person })}</li>)}
            </ul>
          </div>
        )}
        {result.published > 0 ? publishedNote(result.published) : result.moved > 0 && <p>{scheduleLink}</p>}
        {done}
      </div>
    );
  }

  if (!preview.shifts) return <div className="space-y-3">{publishedNote(preview.published)}{done}</div>;

  return (
    <div className="space-y-3 rounded-md border border-zinc-300 p-4 dark:border-zinc-700" aria-busy={busy}>
      <p role="status" className="text-sm leading-6">{t('offer', { count: preview.shifts, from: span(from), to: span(to) })}</p>
      <p className={helpClass}>
        {t('assigned', { assigned: preview.assigned, people: preview.people })} {t('dates', { dates: dayList(preview.dates) })}
      </p>
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" className={buttonClass} disabled={busy} aria-busy={busy} onClick={apply}>{t(busy ? 'moving' : 'move')}</button>
        <button type="button" className={secondaryButtonClass} disabled={busy} onClick={leave}>{t('leave')}</button>
      </div>
      {publishedNote(preview.published)}
    </div>
  );
}
