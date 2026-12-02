'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { buttonClass, fieldClass, helpClass, labelClass, secondaryButtonClass, useFormSubmit } from '@/components/kit/form-kit';
import { Menu } from '@/components/kit/menu';
import { pushSubscription } from '@/components/shell/account-actions';
import { clearSnapshots } from '@/lib/pwa/snapshot';
import { MotionSurface, useDelayedPending } from '../motion';

/** One device row, with its times already formatted on the server in the tenant's zone. */
export type KioskDeviceRow = { id: string; name: string; lastSeen: string | null; added: string };

/**
 * The "Kiosk devices" block inside a location's panel (§3b.6): the devices
 * enrolled for it, each revocable from its `⋯` after a question, and the one
 * form that turns *this* browser into a kiosk. Enrolment answers with the
 * device cookie and signs the owner out of this browser, so the only sensible
 * next step is the kiosk screen itself.
 */
export function KioskDevices({ locationId, locationName, devices, continueSetup = false }: {
  locationId: string;
  locationName: string;
  devices: KioskDeviceRow[];
  continueSetup?: boolean;
}) {
  const t = useTranslations('Kiosk');
  const id = useId();
  const { pending: requestPending, error, feedback, send, clear } = useFormSubmit();
  const [name, setName] = useState('');
  const [enrolStep, setEnrolStep] = useState(continueSetup);
  const nameInput = useRef<HTMLInputElement>(null);
  // Locked until the kiosk page arrives: a second click would enrol a second device.
  const [navigating, setNavigating] = useState(false);
  const pending = requestPending || navigating;
  const showPending = useDelayedPending(pending);

  async function enrol(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The response set the device cookie and ended the owner's session. What
    // sign-out leaves behind goes too: the owner's offline snapshot and push
    // subscription (the push job drops the server row once the browser has).
    // A full load, as sign-out does: the client router cache still holds the
    // signed-in pages.
    await send('/api/owner/kiosk-devices', { locationId, name }, 'device', async () => {
      setNavigating(true);
      clearSnapshots();
      await (await pushSubscription())?.unsubscribe().catch(() => false);
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign('/kiosk');
    });
  }

  return (
    <section aria-labelledby={`${id}-title`} className="mt-8 border-t border-zinc-300 pt-6 dark:border-zinc-700">
      <h3 id={`${id}-title`} className="text-base font-medium">{t('devicesTitle')}</h3>
      <p className={`mt-2 ${helpClass}`}>{t('devicesHelp')}</p>
      {devices.length === 0 ? <p className={`mt-4 ${helpClass}`}>{t('devicesNone')}</p> : (
        <ul className="mt-4">
          {devices.map((device) => <DeviceRow key={device.id} device={device} />)}
        </ul>
      )}
      {!enrolStep ? <MotionSurface key="tips"><div className="mt-6 space-y-3">
        <p className={helpClass}>{t('tipsBeforeKiosk')}</p>
        <div className="flex flex-wrap gap-3">
          <Link href={`/owner/attendance/tips?locationId=${encodeURIComponent(locationId)}&kioskLocation=${encodeURIComponent(locationId)}`} className={buttonClass}>{t('reviewTips')}</Link>
          <button type="button" onClick={() => { flushSync(() => setEnrolStep(true)); nameInput.current?.focus(); }} className={secondaryButtonClass}>{t('skipTips')}</button>
        </div>
      </div></MotionSurface> : <MotionSurface key="enrol"><form onSubmit={enrol} aria-busy={pending} className="mt-6 space-y-4">
        <div className="space-y-2">
          <label htmlFor={`${id}-name`} className={labelClass}>{t('deviceName')}</label>
          <input ref={nameInput} id={`${id}-name`} type="text" required maxLength={100} autoComplete="off" disabled={pending} value={name}
            aria-describedby={`${id}-name-help`} onChange={(event) => { setName(event.target.value); clear(); }} className={fieldClass} />
          <p id={`${id}-name-help`} className={helpClass}>{t('deviceNameHelp')}</p>
        </div>
        <p className={helpClass}>{t('enrolHelp', { location: locationName })}</p>
        {error && <MotionSurface key={error}><p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error === 'attendanceDisabled' ? 'moduleOff' : error)}</p></MotionSurface>}
        <p role="status" className="sr-only">{pending ? t('enrolling') : ''}</p>
        <button type="submit" disabled={pending} aria-busy={pending} className={buttonClass}>{t(showPending ? 'enrolling' : 'enrol')}</button>
      </form></MotionSurface>}
    </section>
  );
}

function DeviceRow({ device }: { device: KioskDeviceRow }) {
  const t = useTranslations('Kiosk');
  const { error, feedback, sendDelete } = useFormSubmit();
  return (
    <li className="grid gap-2 border-b border-zinc-200 py-3 last:border-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center dark:border-zinc-800">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="text-base leading-7">{device.name}</p>
        <p className={helpClass}>{device.lastSeen ? t('lastSeen', { time: device.lastSeen }) : t('neverSeen')} · {t('added', { time: device.added })}</p>
      </div>
      <div className="flex flex-col items-end">
        <Menu
          label={t('deviceActions', { name: device.name })}
          items={[{
            label: t('revoke'),
            danger: { question: t('revokeQuestion', { name: device.name }), confirm: t('revoke') },
            onSelect: () => sendDelete(`/api/owner/kiosk-devices/${device.id}`),
          }]}
        />
        {error && <MotionSurface><p ref={feedback} tabIndex={-1} role="alert" className="max-w-xs text-right text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t('revokeFailed')}</p></MotionSurface>}
      </div>
    </li>
  );
}
