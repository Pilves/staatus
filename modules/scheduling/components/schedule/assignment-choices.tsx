'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useDelayedFeedback } from './use-delayed-feedback';
import { useTranslations } from 'next-intl';
import { openingChoices } from '../../server/opening-choices';
import type { GridShift } from '../../server/grid';
import type { ShiftPrecheck } from '../../server/precheck-read';

export function AssignmentChoices({ periodId, shifts, employeeId, onAssigned, onDetails, onBusy }: {
  periodId: string; shifts: GridShift[]; employeeId: string;
  onAssigned: () => void; onDetails: (shift: GridShift) => void; onBusy: (busy: boolean) => void;
}) {
  const t = useTranslations('ScheduleAssignment');
  const rules = useTranslations('ManagerDay');
  const choices = openingChoices(shifts);
  const [checks, setChecks] = useState<Record<string, ShiftPrecheck> | null>(null);
  const [error, setError] = useState(false);
  const checkingFeedback = useDelayedFeedback(!checks && !error);
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    Promise.all(openingChoices(shifts).map(async ({ shift }) => {
      const response = await fetch(`/api/owner/periods/${periodId}/shifts/${shift.id}/precheck`, { signal: controller.signal });
      if (!response.ok) throw new Error('precheck');
      const body = await response.json() as { precheck: ShiftPrecheck };
      return [shift.id, body.precheck] as const;
    })).then(entries => { if (!controller.signal.aborted) setChecks(Object.fromEntries(entries)); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [periodId, shifts]);
  useEffect(() => { if (checks) root.current?.querySelector<HTMLButtonElement>('button[data-assignment-choice]:not(:disabled)')?.focus(); }, [checks]);

  async function assign(shift: GridShift) {
    if (lock.current) return;
    lock.current = true; setPending(true); onBusy(true); setError(false);
    try {
      const response = await fetch(`/api/owner/periods/${periodId}/shifts/${shift.id}/assignment`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId, onlyIfOpen: true }),
      });
      if (!response.ok) throw new Error('assignment');
      onAssigned();
    } catch { setError(true); }
    finally { lock.current = false; setPending(false); onBusy(false); }
  }
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const buttons = [...(root.current?.querySelectorAll<HTMLButtonElement>('button[data-assignment-choice]:not(:disabled)') ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0 || !buttons.length) return;
    event.preventDefault(); buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length-1)) % buttons.length].focus();
  }
  return <div ref={root} onKeyDown={keys} aria-busy={pending || !checks && !error}>
    {!checks && !error && <p role="status" className="py-3 text-sm">{checkingFeedback ? t('checking') : ''}</p>}
    {error && <p role="alert" className="my-3 text-sm text-red-700 dark:text-red-300">{t('changed')}</p>}
    <div className="space-y-2">{choices.map(({ shift, count }) => {
      const reason = checks?.[shift.id]?.results[employeeId];
      const allowed = reason === null;
      return <div key={shift.id}>
        <button type="button" data-assignment-choice disabled={!checks || !allowed || pending || error}
          onClick={() => assign(shift)}
          className="w-full rounded-md border border-zinc-400 p-3 text-left text-sm focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60">
          <span className="font-mono">{shift.startTime}–{shift.endTime}{shift.endsNextDay ? ' +1' : ''}</span> · {shift.roleName}
          <span className="block text-xs">{t('open', { count })}</span>
        </button>
        {checks && !allowed && <p className="mt-1 text-sm">{reason ? rules(`reason_${reason}`) : t('unavailable')}</p>}
        {((checks && !allowed) || error) && <button type="button" disabled={pending} onClick={() => onDetails(shift)} className="text-sm underline underline-offset-4">{t('details')}</button>}
      </div>;
    })}</div>
    {checks && !error && <p className="mt-3 text-xs text-zinc-600 dark:text-zinc-400">{t('keyboard')}</p>}
  </div>;
}
