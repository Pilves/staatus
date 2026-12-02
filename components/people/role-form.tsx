'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { formatDay } from '@/lib/i18n/dates';
import { usePanel, usePanelDirty, usePanelPending } from '@/components/kit/panel';
import { buttonClass, fieldClass, helpClass, labelClass, useFormSubmit } from '../kit/form-kit';
import { useDelayedPending } from '../kit/use-delayed-pending';
import { OptionsFieldset } from './employee-form';

/**
 * `rate` is the role's hourly rate in force today, `12.50`, and `upcoming`
 * the changes dated after today (ADR 0044); only the owner's page has them.
 * `locationIds` empty means every location.
 */
type Role = { id: string; name: string; rate?: string | null; upcoming?: { from: string; rate: string | null }[]; locationIds: string[] };
type Option = { id: string; name: string };

/** `today` on the tenant's calendar is the day a changed rate applies from unless another is chosen; absent, the server takes today. */
export function RoleForm({ role, locations = [], today = '' }: { role?: Role; locations?: Option[]; today?: string }) {
  const t = useTranslations('OwnerRoles');
  const locale = useLocale();
  const router = useRouter();
  const id = useId();
  const { pending, saved, error, feedback, send, clear } = useFormSubmit();
  // The rate is payroll's (ADR 0044): it is sent after the role, and its own refusal is shown in the role's place.
  const [rateError, setRateError] = useState<'periodClosed' | 'invalidRequest' | 'unavailable' | null>(null);
  // In a Setup panel a save closes it; on the setup checklist this is a no-op.
  const { close } = usePanel();
  const setPanelPending = usePanelPending();
  const submitting = useRef(false);
  const [name, setName] = useState(role?.name ?? '');
  const [rate, setRate] = useState(role?.rate ?? '');
  const [rateFrom, setRateFrom] = useState(today);
  // A new role saved whose rate was refused: the next submit sends only the rate for it.
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [ratePending, setRatePending] = useState(false);
  const busy = pending || ratePending;
  const showPending = useDelayedPending(busy);
  // `useFormSubmit` moves focus to its own outcomes; a retried rate is not one of them.
  useEffect(() => { if (!ratePending && rateError) feedback.current?.focus(); }, [ratePending, rateError, feedback]);
  // `8,5` typed over a stored `8.50` is not a change.
  const stored = role?.rate ?? '';
  const typed = rate.trim().replace(',', '.');
  const rateChanged = typed !== stored && (typed === '' || stored === '' || Number(typed) !== Number(stored));
  // Every box ticked stands for "every location", so a new role starts everywhere.
  const all = locations.map((location) => location.id);
  const storedLocations = role?.locationIds.length ? role.locationIds : all;
  const [locationIds, setLocationIds] = useState(storedLocations);
  const locationsChanged = [...locationIds].sort().join() !== [...storedLocations].sort().join();
  usePanelDirty(name !== (role?.name ?? '') || rateChanged || locationsChanged);
  const endpoint = role ? `/api/owner/roles/${role.id}` : '/api/owner/roles';

  /** Dates the role's rate from the chosen day, today when none; only when it was edited, so a save never clears a rate this form did not show. */
  async function sendRate(roleId: string) {
    if (!rateChanged) return true;
    try {
      const response = await fetch('/api/owner/payroll/rates', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roleId, rate: rate.trim() === '' ? null : rate.trim(), ...(rateFrom ? { from: rateFrom } : {}) }),
      });
      if (response.ok) return true;
      setRateError(response.status === 409 ? 'periodClosed' : response.status === 400 ? 'invalidRequest' : 'unavailable');
    } catch {
      setRateError('unavailable');
    }
    return false;
  }

  function created() {
    setCreatedId(null); setName(''); setRate(''); setRateFrom(today); setLocationIds(all); close();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Registered before the first await, so the panel cannot be dismissed while a
    // write is in flight; a second submit must not release the first one's guard.
    if (submitting.current) return;
    submitting.current = true;
    setPanelPending(true);
    try {
      setRateError(null);
      // The role already exists and only its rate failed: retry the rate alone, never the role.
      if (createdId) {
        setRatePending(true);
        try {
          if (await sendRate(createdId)) { created(); router.refresh(); }
        } finally {
          setRatePending(false);
        }
        return;
      }
      const body = {
        name,
        // All ticked is saved as none, so a location added later includes the role too.
        ...(locationsChanged ? { locationIds: locationIds.length === all.length ? [] : locationIds } : {}),
      };
      // `send` awaits the rate inside its pending state and refreshes once both settle.
      if (role) {
        await send(endpoint, body, 'role', async () => { if (await sendRate(role.id)) close(); }, 'PATCH');
      } else {
        await send('/api/owner/roles', body, 'role', async (record) => {
          const id = (record as { id: string }).id;
          if (await sendRate(id)) { created(); return; }
          // No refresh: on the setup checklist it would replace this form with the done step and hide the failed rate.
          setCreatedId(id);
          return false;
        });
      }
    } finally {
      submitting.current = false;
      setPanelPending(false);
    }
  }

  return (<>
    <p role="status" className="sr-only">{busy ? t('saving') : ''}</p>
    <form onSubmit={submit} aria-busy={busy} className="space-y-5">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="max-w-md space-y-2">
        <label htmlFor={`${id}-name`} className={labelClass}>{t('name')}</label>
        <input id={`${id}-name`} name="name" type="text" required maxLength={100} disabled={busy || createdId !== null} value={name} aria-describedby={`${id}-help`} onChange={(event) => { setName(event.target.value); clear(); }} className={fieldClass} />
        {!role && <p id={`${id}-help`} className={helpClass}>{t('nameHelp')}</p>}
      </div>
      <div className="max-w-md space-y-2">
        <label htmlFor={`${id}-rate`} className={labelClass}>{t('rate')}</label>
        <input id={`${id}-rate`} name="rate" type="text" inputMode="decimal" autoComplete="off" disabled={busy} value={rate} aria-describedby={`${id}-rate-help`} onChange={(event) => { setRate(event.target.value); clear(); }} className={`${fieldClass} tabular-nums`} />
        <p id={`${id}-rate-help`} className={helpClass}>
          {t('rateHelp')}
          {role?.upcoming?.map((change) => ` · ${t('rateUpcoming', { date: formatDay(locale, change.from), rate: change.rate ?? t('rateNone') })}`)}
        </p>
      </div>
      {rateChanged && (
        <div className="max-w-md space-y-2">
          <label htmlFor={`${id}-rate-from`} className={labelClass}>{t('rateFrom')}</label>
          <input id={`${id}-rate-from`} name="rateFrom" type="date" required disabled={busy} value={rateFrom} aria-describedby={`${id}-rate-from-help`} onChange={(event) => { setRateFrom(event.target.value); clear(); }} className={`${fieldClass} tabular-nums`} />
          <p id={`${id}-rate-from-help`} className={helpClass}>{t('rateFromHelp')}</p>
        </div>
      )}
      {locations.length > 1 && (
        // Disabled once the role exists and only its rate is pending: a retry sends the rate alone, so an edit here would be dropped.
        <fieldset disabled={busy || createdId !== null} className="space-y-2">
          {/* The last ticked box stays: a role is worked somewhere. */}
          <OptionsFieldset legend={t('locations')} items={locations} selected={locationIds} onToggle={(optionId, checked) => {
            if (!checked && locationIds.length === 1) return;
            setLocationIds(checked ? [...locationIds, optionId] : locationIds.filter((other) => other !== optionId));
            clear();
          }} />
          <p className={helpClass}>{t('locationsHelp')}</p>
        </fieldset>
      )}
      {(error ?? rateError) && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{createdId && rateError
        // The reason after it, unless it is the generic one, whose "reload the page" would lose the rate.
        ? [t('rateNotSaved'), rateError !== 'unavailable' && t(rateError)].filter(Boolean).join(' ')
        : t(error ?? rateError!)}</p>}
      {saved && !busy && !rateError && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{t(role ? 'updated' : 'created')}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy} aria-busy={busy} className={buttonClass}>{t(showPending ? 'saving' : createdId ? 'saveRate' : role ? 'update' : 'create')}</button>
      </div>
    </form>
  </>);
}
