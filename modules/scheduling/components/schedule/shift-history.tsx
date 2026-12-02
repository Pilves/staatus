'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ClockCounterClockwise } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { dayFormat, timeFormat } from '@/lib/i18n/dates';
import { secondaryButtonClass } from '@/components/kit/form-kit';
import type { ShiftHistoryEntry } from '@/modules/scheduling/server/shift-changes';

/**
 * Who changed this shift, and when, across its versions, fetched
 * when the manager asks for it, as an entry's correction audit is: most shifts
 * are never looked into, and the record only grows, so a read stays true.
 */
export function ShiftHistory({ shiftId }: { shiftId: string }) {
  const t = useTranslations('ShiftHistory');
  const locale = useLocale();
  const [history, setHistory] = useState<{ timeZone: string; entries: ShiftHistoryEntry[] } | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [shown, setShown] = useState(false);

  async function toggle() {
    if (shown) { setShown(false); return; }
    setShown(true);
    if (history !== null || state === 'loading') return;
    setState('loading');
    try {
      const response = await fetch(`/api/owner/shifts/${encodeURIComponent(shiftId)}/history`, { credentials: 'same-origin' });
      const body = await response.json().catch(() => null) as { timeZone?: string; entries?: ShiftHistoryEntry[] } | null;
      if (!response.ok || !body?.entries || !body.timeZone) { setState('failed'); return; }
      setHistory({ timeZone: body.timeZone, entries: body.entries });
      setState('idle');
    } catch {
      setState('failed');
    }
  }

  // The business's zone, like the grid: everyone reads the same local times.
  const zone = history?.timeZone ?? 'UTC';
  const at = dayFormat(locale, { timeZone: zone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const clock = timeFormat(locale, zone);
  const span = (from: string | null, to: string | null) =>
    from && to ? `${clock.format(new Date(from))}–${clock.format(new Date(to))}` : '';

  function line(entry: ShiftHistoryEntry) {
    const time = span(entry.startsAt, entry.endsAt);
    const name = entry.person ?? '';
    switch (entry.kind) {
      case 'create': return entry.person ? t('createdFor', { name, time }) : t('created', { time });
      case 'restore': return entry.person ? t('restoredFor', { name, time }) : t('restored', { time });
      case 'assign': return t('assigned', { name });
      case 'reassign': return t('reassigned', { previous: entry.previousPerson ?? '', name });
      case 'auto_assign': return entry.previousPerson
        ? t('reassigned', { previous: entry.previousPerson, name })
        : t('assigned', { name });
      case 'unassign': return t('unassigned', { previous: entry.previousPerson ?? '' });
      case 'retime': return t('retimed', { previous: span(entry.previousStartsAt, entry.previousEndsAt), time });
      case 'break': return t('breakChanged', { previous: entry.previousBreakMinutes ?? 0, minutes: entry.breakMinutes ?? 0 });
      case 'remove': return entry.person ? t('removedFrom', { name }) : t('removed');
      case 'publish': return t('published');
      case 'discard': return t('discarded');
    }
  }

  return (
    <div className="border-t border-zinc-300 pt-4 dark:border-zinc-700">
      <button type="button" aria-expanded={shown} className={`${secondaryButtonClass} inline-flex items-center gap-2`} onClick={() => void toggle()}>
        <ClockCounterClockwise size={18} {...icon} />{t(shown ? 'hide' : 'show')}
      </button>
      {shown && (
        <div className="mt-3 border-l-2 border-zinc-300 py-1 pl-5 dark:border-zinc-700">
          {state === 'loading' && <p role="status" className="text-sm leading-6">{t('loading')}</p>}
          {state === 'failed' && <p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t('failed')}</p>}
          {history?.entries.length === 0 && <p className="text-sm leading-6">{t('empty')}</p>}
          {history && history.entries.length > 0 && (
            <ol aria-label={t('title')} className="space-y-3">
              {history.entries.map((entry) => (
                <li key={entry.id} className="text-sm leading-6">
                  <p className="font-medium [overflow-wrap:anywhere]">{line(entry)}</p>
                  <p className="text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">
                    {t('by', {
                      who: entry.kind === 'auto_assign' ? t('automatic') : entry.changedBy ?? t('someone'),
                      when: at.format(new Date(entry.changedAt)),
                    })}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}
