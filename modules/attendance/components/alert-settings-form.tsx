'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { buttonClass, checkboxClass, fieldClass, helpClass, labelClass } from '@/components/kit/form-styles';
import type { AlertSettings } from '@/modules/attendance/server/alert-settings';
import { MotionSurface, useActionFocus, useDelayedPending } from './motion';

type Switch = 'noClockIn' | 'autoClosed' | 'timeDiffers' | 'unscheduled' | 'employeeEdit';
const switches: { name: Switch; minutes?: 'noClockInMinutes' | 'timeDiffersMinutes'; min?: number }[] = [
  { name: 'noClockIn', minutes: 'noClockInMinutes', min: 5 },
  { name: 'autoClosed' },
  { name: 'timeDiffers', minutes: 'timeDiffersMinutes', min: 15 },
  { name: 'unscheduled' },
  { name: 'employeeEdit' },
];

/** One location's alert switches, saved together; the page is the server render around it. */
export function AlertSettingsForm({ locationId, initial }: { locationId: string; initial: AlertSettings }) {
  const t = useTranslations('OwnerAttendanceAlerts');
  const router = useRouter();
  const id = useId();
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const form = useRef<HTMLFormElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const restoreFocus = useActionFocus(form, status);
  const changed = JSON.stringify(value) !== JSON.stringify(saved);
  const showPending = useDelayedPending(state === 'saving');

  function change(next: Partial<AlertSettings>) {
    setValue({ ...value, ...next });
    setState('idle');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state === 'saving') return;
    setState('saving');
    // A switched-off minutes field is disabled, so the browser does not check
    // it; an emptied one keeps its saved number rather than failing the save.
    const sent = {
      ...value,
      noClockInMinutes: Number.isNaN(value.noClockInMinutes) ? saved.noClockInMinutes : value.noClockInMinutes,
      timeDiffersMinutes: Number.isNaN(value.timeDiffersMinutes) ? saved.timeDiffersMinutes : value.timeDiffersMinutes,
    };
    try {
      const response = await fetch('/api/owner/attendance/alerts', {
        method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locationId, ...sent }),
      });
      if (!response.ok) { setState('failed'); return; }
      restoreFocus();
      setValue(sent);
      setSaved(sent);
      setState('saved');
      router.refresh();
    } catch { setState('failed'); }
  }

  return (
    <form ref={form} onSubmit={submit} aria-busy={state === 'saving'} className="space-y-4">
      <ul className="space-y-4">
        {switches.map(({ name, minutes, min }) => (
          <li key={name}>
            <label className="flex min-h-11 w-fit cursor-pointer touch-manipulation items-center gap-3 text-base font-medium">
              <input type="checkbox" checked={value[name]} disabled={state === 'saving'} aria-describedby={`${id}-${name}-help`}
                onChange={(event) => change({ [name]: event.target.checked } as Partial<AlertSettings>)} className={checkboxClass} />
              {t(name)}
            </label>
            <p id={`${id}-${name}-help`} className={`ml-8 ${helpClass}`}>{t(`${name}Help`)}</p>
            {minutes && (
              <div className="mt-2 ml-8 w-56">
                <label htmlFor={`${id}-${minutes}`} className={labelClass}>{t(minutes)}</label>
                <input id={`${id}-${minutes}`} type="number" inputMode="numeric" min={min} max={240} step={1} required
                  value={Number.isNaN(value[minutes]) ? '' : value[minutes]} disabled={state === 'saving' || !value[name]}
                  onChange={(event) => change({ [minutes]: event.target.valueAsNumber } as Partial<AlertSettings>)} className={`mt-1 ${fieldClass}`} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {state === 'failed' && <MotionSurface><p role="alert" className="text-sm leading-6 text-red-700 dark:text-red-300">{t('failed')}</p></MotionSurface>}
      <p ref={status} tabIndex={-1} role="status" className={state === 'saving' && !showPending ? 'sr-only' : helpClass}>{state === 'saved' ? t('saved') : state === 'saving' ? t('saving') : ''}</p>
      {(changed || state === 'saving') && <MotionSurface><button type="submit" disabled={state === 'saving'} aria-busy={state === 'saving'} className={buttonClass}>
        {t(showPending ? 'saving' : 'save')}
      </button></MotionSurface>}
    </form>
  );
}
