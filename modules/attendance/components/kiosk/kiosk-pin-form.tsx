'use client';

import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslations } from 'next-intl';
import { buttonClass, fieldClass, helpClass, labelClass, secondaryButtonClass, useFormSubmit } from '@/components/kit/form-kit';
import { MotionSurface, useDelayedPending } from '../motion';

/**
 * Sets or clears a kiosk PIN — the owner's on the person page, the employee's
 * own on Me — against the endpoint the page names. The server answers only
 * `{ set }`, so the form never has a PIN to show and never shows one.
 */
export function KioskPinForm({ endpoint, set, help }: { endpoint: string; set: boolean; help: 'pinOwnerHelp' | 'pinMeHelp' }) {
  const t = useTranslations('Kiosk');
  const id = useId();
  const { pending, saved, error, feedback, send, clear } = useFormSubmit();
  const showPending = useDelayedPending(pending);
  const [pin, setPin] = useState('');
  const [isSet, setIsSet] = useState(set);
  const [cleared, setCleared] = useState(false);
  // Removing locks the person out of the kiosk at once, so it asks first;
  // Cancel is the safe focus (the shift panel's delete pattern).
  const [confirming, setConfirming] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const clearButton = useRef<HTMLButtonElement>(null);

  async function submit(event: { preventDefault(): void }, value: string | null) {
    event.preventDefault();
    if (value !== null && !/^\d{4,6}$/.test(value)) return;
    await send(endpoint, { pin: value }, null, () => {
      setPin('');
      setIsSet(value !== null);
      setCleared(value === null);
      setConfirming(false);
    }, 'PUT');
  }

  return (
    <form onSubmit={(event) => submit(event, pin)} aria-busy={pending} className="space-y-3">
      <p className={helpClass}>{t(help)} {t(isSet ? 'pinSet' : 'pinNotSet')}</p>
      <div className="max-w-xs space-y-2">
        <label htmlFor={`${id}-pin`} className={labelClass}>{t('newPin')}</label>
        <input id={`${id}-pin`} type="password" inputMode="numeric" pattern="[0-9]{4,6}" minLength={4} maxLength={6} autoComplete="off" required
          disabled={pending} value={pin} onChange={(event) => { setPin(event.target.value.replace(/\D/g, '')); clear(); }} className={fieldClass} />
      </div>
      {error && <MotionSurface key={error}><p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error === 'invalidRequest' ? 'invalidPin' : error)}</p></MotionSurface>}
      {saved && !pending && <MotionSurface><p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{t(cleared ? 'pinCleared' : 'pinSaved')}</p></MotionSurface>}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      {confirming
        ? (
          <MotionSurface key="confirm"><div role="group" aria-labelledby={`${id}-clear-question`} className="space-y-3">
            <p id={`${id}-clear-question`} className="text-sm leading-6 font-medium">{t(help === 'pinMeHelp' ? 'clearPinMeQuestion' : 'clearPinOwnerQuestion')}</p>
            <div className="flex flex-wrap gap-3">
              <button type="button" disabled={pending} onClick={(event) => submit(event, null)} className={secondaryButtonClass}>{t(showPending ? 'saving' : 'clearPin')}</button>
              <button ref={cancel} type="button" disabled={pending} onClick={() => { flushSync(() => setConfirming(false)); clearButton.current?.focus(); }} className={secondaryButtonClass}>{t('cancel')}</button>
            </div>
          </div></MotionSurface>
        )
        : (
          <MotionSurface key="actions"><div className="flex flex-wrap gap-3">
            {(pin !== '' || pending) && <MotionSurface><button type="submit" disabled={pending} aria-busy={pending} className={buttonClass}>{t(showPending ? 'saving' : 'savePin')}</button></MotionSurface>}
            {isSet && (
              <button ref={clearButton} type="button" disabled={pending} onClick={() => { clear(); flushSync(() => setConfirming(true)); cancel.current?.focus(); }} className={secondaryButtonClass}>
                {t('clearPin')}
              </button>
            )}
          </div></MotionSurface>
        )}
    </form>
  );
}
