'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { buttonClass, fieldClass, helpClass, labelClass, secondaryButtonClass } from '@/components/kit/form-styles';
import { contributionEuros, customEuros } from '@/lib/billing/contributions';

type CheckoutOutcome = 'returned' | 'completed';
const amountOption = 'inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-zinc-300 px-4 has-checked:border-accent has-focus-visible:outline-2 dark:border-zinc-700';

function wholeEuros(text: string) {
  const value = /^\d{1,4}$/.test(text.trim()) ? Number(text.trim()) : NaN;
  return value >= customEuros.min && value <= customEuros.max ? value : null;
}

export function BillingAction({ allowMonthly, returned = false }: { allowMonthly: boolean; returned?: boolean }) {
  const t = useTranslations('Billing');
  const locale = useLocale();
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  const [frequency, setFrequency] = useState<'once' | 'monthly'>('once');
  const [euros, setEuros] = useState<number>(contributionEuros[0]);
  const [other, setOther] = useState(false);
  const [otherText, setOtherText] = useState('');
  const [otherError, setOtherError] = useState(false);
  const otherInput = useRef<HTMLInputElement>(null);
  const amount = other ? wholeEuros(otherText) : euros;
  const range = { min: money.format(customEuros.min), max: money.format(customEuros.max) };
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<CheckoutOutcome | null>(returned ? 'returned' : null);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const requestId = useRef<string | null>(null);

  useEffect(() => {
    function resume() {
      const previous = window.history.state?.staatusSupportCheckout;
      if (previous && typeof previous.requestId === 'string') {
        requestId.current = previous.requestId;
        setOutcome(previous.outcome === 'completed' ? 'completed' : 'returned');
      }
      submitting.current = false;
      setPending(false);
    }
    resume();
    window.addEventListener('pageshow', resume);
    return () => window.removeEventListener('pageshow', resume);
  }, []);

  function remember(previous: CheckoutOutcome) {
    // The marker belongs to this history entry, including back navigation without bfcache.
    window.history.replaceState({ ...window.history.state, staatusSupportCheckout: { outcome: previous, requestId: requestId.current } }, '');
  }

  function startNewContribution() {
    const state = { ...window.history.state };
    delete state.staatusSupportCheckout;
    const url = new URL(window.location.href);
    url.searchParams.delete('checkout');
    window.history.replaceState(state, '', url);
    requestId.current = null;
    setFrequency('once');
    setEuros(contributionEuros[0]);
    setOther(false);
    setOtherText('');
    setOtherError(false);
    setError(null);
    setOutcome(null);
  }

  async function openStripe() {
    if (submitting.current) return;
    if (amount === null) {
      setOtherError(true);
      otherInput.current?.focus();
      return;
    }
    submitting.current = true;
    setPending(true);
    setError(null);
    let leaving = false;
    try {
      requestId.current ??= crypto.randomUUID();
      const response = await fetch('/api/owner/billing/checkout', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ euros: amount, frequency, requestId: requestId.current }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || typeof result?.url !== 'string') {
        if (result?.error === 'checkout_completed') {
          remember('completed');
          setOutcome('completed');
          return;
        }
        if (result?.error === 'checkout_expired') requestId.current = null;
        setError(result?.error === 'monthly_exists' ? t('alreadyMonthly') : response.status === 401 ? t('signInAgain') : response.status === 403 ? t('accessChanged') : t('tryAgain'));
        return;
      }
      const url = new URL(result.url);
      if (url.origin !== 'https://checkout.stripe.com') {
        setError(t('tryAgain'));
        return;
      }
      remember('returned');
      window.location.assign(url.href);
      leaving = true;
    } catch {
      setError(t('tryAgain'));
    } finally {
      if (!leaving) { submitting.current = false; setPending(false); }
    }
  }

  if (outcome) return <div className="max-w-xl space-y-4">
    <p role="status">{t(outcome)}</p>
    <button type="button" className={secondaryButtonClass} onClick={startNewContribution}>{t('newContribution')}</button>
  </div>;

  return <div className="max-w-xl space-y-5">
    <fieldset disabled={pending}>
      <legend className="mb-2 text-sm font-medium">{t('frequency')}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {(['once', 'monthly'] as const).map(value => <label key={value} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-md border border-zinc-300 px-4 py-3 has-checked:border-accent has-checked:bg-accent/5 has-disabled:cursor-default has-disabled:opacity-60 dark:border-zinc-700">
          <input type="radio" name="support-frequency" checked={frequency === value} disabled={value === 'monthly' && !allowMonthly} onChange={() => { setFrequency(value); requestId.current = null; setError(null); }} />
          {t(value)}
        </label>)}
      </div>
    </fieldset>
    <fieldset disabled={pending}>
      <legend className="mb-2 text-sm font-medium">{t('amount')}</legend>
      <div className="flex flex-wrap gap-2">
        {contributionEuros.map(value => <label key={value} className={amountOption}>
          <input type="radio" name="contribution" checked={!other && euros === value} onChange={() => { setEuros(value); setOther(false); setOtherError(false); requestId.current = null; setError(null); }} />
          {money.format(value)}
        </label>)}
        <label className={amountOption}>
          <input type="radio" name="contribution" checked={other} onChange={() => { setOther(true); setOtherError(false); requestId.current = null; setError(null); }} />
          {t('otherAmount')}
        </label>
      </div>
      {other && <div className="mt-4 space-y-2">
        <label htmlFor="support-other-amount" className={labelClass}>{t('otherAmountLabel')}</label>
        <input id="support-other-amount" ref={otherInput} className={`${fieldClass} sm:max-w-40`} inputMode="numeric" autoComplete="off" enterKeyHint="go"
          value={otherText} aria-invalid={otherError || undefined} aria-describedby="support-other-amount-note"
          onChange={event => { setOtherText(event.target.value); setOtherError(false); requestId.current = null; setError(null); }}
          onKeyDown={event => { if (event.key === 'Enter') void openStripe(); }} />
        {/* A keyed swap mounts the error as a new alert so screen readers announce it. */}
        <p key={otherError ? 'error' : 'help'} id="support-other-amount-note" role={otherError ? 'alert' : undefined}
          className={otherError ? 'text-sm leading-6 text-red-700 dark:text-red-300' : helpClass}>
          {t(otherError ? 'otherAmountInvalid' : 'otherAmountHelp', range)}
        </p>
      </div>}
    </fieldset>
    <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t(frequency === 'once' ? 'onceHelp' : 'monthlyHelp')}</p>
    <button type="button" onClick={openStripe} disabled={pending} aria-busy={pending} className={buttonClass}>
      {pending ? t('opening') : amount === null ? t(frequency) : t(frequency === 'once' ? 'contribute' : 'subscribe', { amount: money.format(amount) })}
    </button>
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
  </div>;
}

export function StopMonthly({ subscriptionId }: { subscriptionId: string }) {
  const t = useTranslations('Billing');
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState(false);
  const inFlight = useRef(false);
  const firstAction = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (restoreFocus.current) firstAction.current?.focus();
  }, [confirming]);
  function confirm(next: boolean) {
    restoreFocus.current = true;
    setConfirming(next);
  }

  async function stop() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(false);
    try {
      const result = await fetch('/api/owner/billing/cancel', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriptionId }) });
      if (!result.ok) throw new Error('stop_failed');
      setEnding(true);
      router.refresh();
    } catch { setError(true); }
    finally { inFlight.current = false; setPending(false); }
  }

  if (ending) return <p role="status">{t('ending')}</p>;
  return <div className="space-y-2">
    {confirming ? <>
      <p>{t('stopQuestion')}</p>
      <div className="flex flex-wrap gap-3">
        <button type="button" className={secondaryButtonClass} ref={firstAction} disabled={pending} onClick={() => confirm(false)}>{t('keepMonthly')}</button>
        <button type="button" className={secondaryButtonClass} disabled={pending} aria-busy={pending} onClick={stop}>{t('confirmStop')}</button>
      </div>
    </> : <button type="button" className={secondaryButtonClass} ref={firstAction} onClick={() => confirm(true)}>{t('stop')}</button>}
    {error && <p role="alert">{t('stopError')}</p>}
  </div>;
}
