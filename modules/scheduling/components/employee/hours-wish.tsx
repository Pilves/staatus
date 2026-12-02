'use client';

import { useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { fieldClass, helpClass, secondaryButtonClass } from '@/components/kit/form-kit';
import { AVERAGE_MONTH_WEEKS } from '@/lib/people/hours-basis';

type Wish = { desired: number | null; min: number | null; max: number | null; basis: 'week' | 'month' };

/**
 * Monthly hours wish (§3.8, ADR 0019), saved in the workplace basis.
 * The owner's min/max are shown as the allowed range and
 * enforced by the input's own bounds; the route checks them again.
 */
export function HoursWish({ wish, labelledBy }: { wish: Wish; labelledBy: string }) {
  const t = useTranslations('EmployeeHoursWish');
  const router = useRouter();
  const feedbackText = useTranslations('M18Preferences');
  const id = useId();
  const toMonth = (amount: number | null, basis: Wish['basis']) => amount === null ? null : basis === 'month' ? amount : Math.round(amount * AVERAGE_MONTH_WEEKS);
  const [current, setCurrent] = useState(wish);
  const [value, setValue] = useState(() => wish.desired === null ? '' : String(toMonth(wish.desired, wish.basis)));
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'range' | 'error'>('idle');
  const inFlight = useRef(false);
  const month = current.basis === 'month';
  const low = toMonth(Math.max(1, current.min ?? 1), current.basis)!;
  const high = toMonth(current.max ?? (month ? 744 : 168), current.basis)!;
  const savedMonth = toMonth(current.desired, current.basis);

  async function save() {
    const next = value.trim() === '' ? null : Number(value);
    if (next === savedMonth || inFlight.current) return;
    if (next !== null && (!Number.isInteger(next) || next < low || next > high)) {
      setStatus('range');
      return;
    }
    inFlight.current = true;
    setStatus('saving');
    try {
      const response = await fetch('/api/employee/me/desired-hours', {
        method: 'PUT', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hours: next, inputBasis: 'month' }),
      });
      if (response.ok) {
        const result = await response.json() as { wish: Wish };
        setCurrent(result.wish);
        const saved = toMonth(result.wish.desired, result.wish.basis);
        setValue(saved === null ? '' : String(saved));
        setStatus('saved');
        // Pages the nav cached before this write must not show the old value.
        router.refresh();
      } else {
        setStatus(response.status === 400 ? 'range' : 'error');
      }
    } catch {
      setStatus('error');
    } finally {
      inFlight.current = false;
    }
  }

  const dirty = (value.trim() === '' ? null : Number(value)) !== savedMonth;
  const typed = Number(value);
  const weekly = !month && value.trim() !== '' && Number.isInteger(typed) && typed >= low && typed <= high
    ? Math.round(typed / AVERAGE_MONTH_WEEKS) : null;

  const range = current.min !== null && current.max !== null ? t('rangeBoth', { min: low, max: high })
    : current.min !== null ? t('rangeMin', { min: low })
      : current.max !== null ? t('rangeMax', { max: high }) : null;

  return (
    <form
      onSubmit={(event) => { event.preventDefault(); void save(); }}
      className="mt-1 space-y-3"
      aria-busy={status === 'saving'}
    >
      <p id={`${id}-help`} className={helpClass}>
        {range ? `${range} ` : ''}{t('helpMonth')} {!month && t('weeklyRounding')}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={low}
          max={high}
          step={1}
          value={value}
          disabled={status === 'saving'}
          placeholder="—"
          aria-labelledby={labelledBy}
          aria-describedby={`${id}-help ${id}-status`}
          aria-invalid={status === 'range' || undefined}
          onChange={(event) => { setValue(event.target.value); if (status !== 'saving') setStatus('idle'); }}
          className={`${fieldClass} max-w-28 tabular-nums`}
        />
        <span className="text-sm whitespace-nowrap text-zinc-600 dark:text-zinc-400">{t('unitMonth')}</span>
        {weekly !== null && (
          <span className="text-sm whitespace-nowrap text-zinc-600 dark:text-zinc-400 tabular-nums">
            {t('weeklyEquivalent', { hours: weekly })}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="submit" disabled={status === 'saving' || !dirty} className={secondaryButtonClass}>
          {status === 'saving' ? t('saving') : feedbackText('saveHours')}
        </button>
        <p
          id={`${id}-status`}
          role={status === 'range' || status === 'error' ? 'alert' : 'status'}
          className={`min-h-6 text-sm leading-6 ${status === 'range' || status === 'error'
            ? 'text-red-700 dark:text-red-300' : 'text-zinc-700 dark:text-zinc-300'}`}
        >
          {status === 'saving' ? t('saving')
            : status === 'saved' ? (current.desired === null ? t('cleared') : t('savedMonth'))
              : status === 'range' ? t('outOfRange', { min: low, max: high })
                : status === 'error' ? t('unavailable')
                  : dirty ? feedbackText('unsaved') : ''}
        </p>
      </div>
    </form>
  );
}
