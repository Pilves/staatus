'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { Eye, EyeSlash, GoogleLogo, SignIn } from '@phosphor-icons/react/dist/ssr';
import { useTranslations } from 'next-intl';
import { icon } from '@/components/icon';
import { usePressMotion } from '@/components/kit/native/use-press-motion';
import { isValidNewPassword, loginRefusal, resetTokenFromFragment } from '@/lib/auth/form';
import { AuthHeading } from './auth-heading';
import motion from './auth-motion.module.css';
import { TransitionShell } from './transition-shell';

type Mode = 'login' | 'forgot' | 'reset' | 'invite';
type Field = 'email' | 'password' | 'confirmPassword';
type ErrorKey = 'missingToken' | 'expiredToken' | 'invalidEmail' | 'invalidPassword' |
  'passwordRequired' | 'passwordTooLong' | 'passwordMismatch' | 'invalidCredentials' |
  'rateLimited' | 'loginLocked' | 'loginClientLimited' | 'unavailable' | 'invalidRequest' | 'invitationPasswordError' |
  GoogleErrorKey;
/** What the Google callback reported when it sent the browser back to an invitation (ADR 0063). */
type GoogleErrorKey = 'invitationGoogleMismatch' | 'googleUnverifiedEmail' | 'invitationGoogleFailed' | 'expiredToken';

const inputClass = 'min-h-12 w-full rounded-[var(--native-radius-small)] border border-zinc-500 bg-zinc-50 px-3 py-2 text-base text-zinc-950 caret-zinc-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 dark:bg-zinc-950 dark:text-zinc-50 dark:caret-zinc-50';
const linkClass = `inline-flex min-h-11 items-center rounded-[6px] text-sm text-zinc-700 underline decoration-accent underline-offset-4 touch-manipulation focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent dark:text-zinc-300 ${motion.press}`;
// The submit button's look, also used on the sign-in link after an invitation is accepted.
const primaryClass = 'inline-flex min-h-12 w-full touch-manipulation select-none items-center justify-center rounded-[6px] bg-accent px-4 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
const errorClass = 'text-sm leading-6 text-red-700 dark:text-red-300';
// The invitation token kept for this tab while Google signs the person in
// (ADR 0063): a refusal comes back without it, and no URL ever carries it.
const KEPT_TOKEN = 'staatus.invitation-token';

function takeKeptToken(): string | null {
  try {
    const kept = sessionStorage.getItem(KEPT_TOKEN);
    sessionStorage.removeItem(KEPT_TOKEN);
    return kept && /^[A-Za-z0-9_-]{43}$/.test(kept) ? kept : null;
  } catch {
    return null;
  }
}

/**
 * `heading` is for the token pages: the token lives in the fragment, so only
 * this component knows whether the link works, and an invalid link must not
 * sit under "Set up your account". `google`, on an invitation, offers accepting
 * with Google and carries what a previous attempt came back with.
 */
export function AuthForm({ mode, invitationKind = 'owner', heading, google, next }: {
  mode: Mode;
  /** Where a sign-in returns to; the login page passes only the consent screen's own path. */
  next?: string;
  invitationKind?: 'owner' | 'employee';
  heading?: { title: string; description: string };
  google?: { error?: GoogleErrorKey };
}) {
  const submitButton = useRef<HTMLButtonElement>(null);
  const submitPress = usePressMotion(submitButton);
  const t = useTranslations('Auth');
  const privacy = useTranslations('Privacy');
  const onboarding = useTranslations('Onboarding');
  const invitation = mode === 'invite';
  const setsPassword = mode === 'reset' || invitation;
  const id = useId();
  const [status, setStatus] = useState<'idle' | 'pending' | 'success'>('idle');
  const [error, setError] = useState<ErrorKey | null>(null);
  // How long a sign-in lock has left, for the two lock messages.
  const [lockMinutes, setLockMinutes] = useState(0);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, ErrorKey>>>({});
  const [privacyMissing, setPrivacyMissing] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [invitationAccount, setInvitationAccount] = useState<'new' | 'existing'>('new');
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [ready, setReady] = useState(false);
  const [tokenReady, setTokenReady] = useState<boolean | null>(setsPassword ? null : true);
  const token = useRef<string | null>(null);
  const captured = useRef(false);
  const submitting = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const pending = status === 'pending';
  const endpoint = invitation ? 'accept-invitation' : mode === 'forgot' ? 'forgot-password' : setsPassword ? 'reset-password' : 'login';

  useEffect(() => {
    // Native form posts cannot reach the JSON-only auth endpoints safely.
    setReady(true);
    if (!setsPassword || captured.current) return;
    // Keep the first capture through StrictMode's repeated effect setup.
    captured.current = true;
    // Back from Google, the token is the one this tab kept, unless the attempt found the invitation dead.
    const kept = invitation ? takeKeptToken() : null;
    const dead = google?.error === 'expiredToken';
    token.current = dead ? null : resetTokenFromFragment(window.location.hash) ?? kept;
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
    setTokenReady(Boolean(token.current));
    if (!token.current) setError(dead ? 'expiredToken' : 'missingToken');
    else if (google?.error) setError(google.error);
  }, [setsPassword, invitation, google?.error]);

  useEffect(() => {
    if (error || status === 'success') feedback.current?.focus();
  }, [error, status]);

  function trackCapsLock(event: KeyboardEvent<HTMLInputElement>) {
    setCapsLockOn(event.getModifierState('CapsLock'));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || status === 'success') return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const email = String(data.get('email') ?? '').trim();
    const password = String(data.get('password') ?? '');
    const confirmation = String(data.get('confirmPassword') ?? '');
    const invalid: Partial<Record<Field, ErrorKey>> = {};
    setError(null);

    if (!setsPassword) {
      const emailInput = form.elements.namedItem('email') as HTMLInputElement;
      if (!email || email.length > 320 || !emailInput.validity.valid) invalid.email = 'invalidEmail';
    }
    if (mode === 'login') {
      if (!password) invalid.password = 'passwordRequired';
      else if (new TextEncoder().encode(password).byteLength > 72) invalid.password = 'passwordTooLong';
    }
    if (setsPassword) {
      if (!token.current) {
        setError('missingToken');
        return;
      }
      if (new TextEncoder().encode(password).byteLength > 72) invalid.password = 'passwordTooLong';
      else if (!isValidNewPassword(password)) invalid.password = 'invalidPassword';
      if (confirmation !== password) invalid.confirmPassword = 'passwordMismatch';
    }
    // Onboarding cannot create the account without acknowledging the privacy
    // notice (§2.5); the server enforces the same precondition.
    const privacyMissed = invitation && data.get('privacyAccepted') !== 'on';
    setPrivacyMissing(privacyMissed);
    setFieldErrors(invalid);
    const firstInvalid = Object.keys(invalid)[0];
    if (firstInvalid) {
      (form.elements.namedItem(firstInvalid) as HTMLInputElement).focus();
      return;
    }
    if (privacyMissed) {
      (form.elements.namedItem('privacyAccepted') as HTMLInputElement).focus();
      return;
    }

    // React state updates alone do not stop two submits in the same event tick.
    submitting.current = true;
    setStatus('pending');
    let succeeded = false;
    try {
      const body = invitation ? { token: token.current, password, privacyAccepted: true, kind: invitationKind } :
        setsPassword ? { token: token.current, password } :
        mode === 'forgot' ? { email } : { email, password };
      const response = await fetch(`/api/auth/${endpoint}`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => null);
      const expectedStatus = mode === 'forgot' ? 202 : 200;
      if (response.status === expectedStatus && (mode === 'login' ? typeof result?.user?.id === 'string' : result?.ok === true)) {
        if (mode === 'login') {
          window.location.assign(next ?? '/');
        } else {
          token.current = null;
          form.reset();
          setShowPassword(false);
          setStatus('success');
        }
        succeeded = true;
      } else if (response.status === 429) {
        const refusal = mode === 'login' ? loginRefusal(result) : { key: 'rateLimited' as const };
        if ('minutes' in refusal) setLockMinutes(refusal.minutes);
        setError(refusal.key);
      } else if (mode === 'login' && response.status === 401) {
        setError('invalidCredentials');
      } else if (invitation && response.status === 400 && result?.error === 'invalid_credentials') {
        setError('invitationPasswordError');
      } else if (setsPassword && response.status === 400 && result?.error === (invitation ? 'invalid_invitation' : 'invalid_or_expired_token')) {
        token.current = null;
        form.reset();
        setTokenReady(false);
        setError('expiredToken');
      } else {
        setError([400, 403, 404, 413, 415].includes(response.status) ? 'invalidRequest' : 'unavailable');
      }
    } catch {
      setError('unavailable');
    } finally {
      if (!succeeded) {
        submitting.current = false;
        setStatus('idle');
      }
    }
  }

  /**
   * Accepting with Google (ADR 0063): the same privacy acknowledgement as the
   * password, then the token goes to the start route, which answers with
   * Google's address. The page stays busy while the browser leaves.
   */
  async function continueWithGoogle(event: MouseEvent<HTMLButtonElement>) {
    const form = event.currentTarget.form;
    const secret = token.current;
    if (!form || submitting.current) return;
    if (!secret) {
      setError('missingToken');
      return;
    }
    const privacyMissed = new FormData(form).get('privacyAccepted') !== 'on';
    setError(null);
    setFieldErrors({});
    setPrivacyMissing(privacyMissed);
    if (privacyMissed) {
      (form.elements.namedItem('privacyAccepted') as HTMLInputElement).focus();
      return;
    }

    submitting.current = true;
    setStatus('pending');
    try {
      const response = await fetch('/api/auth/google', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: secret, kind: invitationKind, privacyAccepted: true }),
      });
      const result = await response.json().catch(() => null);
      if (response.ok && typeof result?.location === 'string') {
        try {
          sessionStorage.setItem(KEPT_TOKEN, secret);
        } catch {
          // Without storage a refusal sends the person back to the email link.
        }
        window.location.assign(result.location);
        return;
      }
      setError(response.status === 429 ? 'rateLimited' : response.status >= 500 ? 'unavailable' : 'invalidRequest');
    } catch {
      setError('unavailable');
    }
    submitting.current = false;
    setStatus('idle');
  }

  const title = heading && <AuthHeading title={heading.title} description={heading.description} />;

  // Setup is finished either way: owner and employee get the same primary
  // call to sign in, not a plain link, for the identical completed task.
  if (status === 'success' && invitation) {
    return (
      <TransitionShell stage="invitation-success"><div className="space-y-5">
        {title}
        <p ref={feedback} tabIndex={-1} role="status" className="leading-7 text-zinc-700 focus:outline-none dark:text-zinc-300">
          {invitationKind === 'employee' ? onboarding('accepted') : t('invitationComplete')}
        </p>
        <a href="/login" className={`${primaryClass} ${motion.press}`}>{t('signIn')}</a>
      </div></TransitionShell>
    );
  }

  if (status === 'success') {
    return (
      <TransitionShell stage="success"><div className="space-y-5">
        {title}
        <p ref={feedback} tabIndex={-1} role="status" className="leading-7 text-zinc-700 focus:outline-none dark:text-zinc-300">
          {t(mode === 'forgot' ? 'forgotAccepted' : 'resetComplete')}
        </p>
        <a href="/login" className={linkClass}>{t('backToLogin')}</a>
      </div></TransitionShell>
    );
  }

  if (setsPassword && tokenReady === false) {
    return (
      <TransitionShell stage="invalid">
        {heading && <AuthHeading title={t(invitation ? 'invitationInvalidTitle' : 'resetInvalidTitle')} />}
        <div className="mt-4 space-y-4">
          <p ref={feedback} tabIndex={-1} role="alert" className="leading-7 text-zinc-700 focus:outline-none dark:text-zinc-300">
            {t(invitation ? error === 'expiredToken' ? 'invitationExpired' : 'invitationMissing' : error === 'expiredToken' ? 'expiredToken' : 'missingToken')}
          </p>
          <div className="space-y-2">
            <a href={invitation ? '/login' : '/forgot-password'} className={linkClass}>{t(invitation ? 'signIn' : 'requestAnotherLink')}</a>
            {!invitation && <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('resetHelp')}</p>}
          </div>
        </div>
      </TransitionShell>
    );
  }

  if (setsPassword && tokenReady === null) {
    return (
      <TransitionShell stage="loading">
        {title}
        {!ready && <p role="status" className={`text-sm leading-6 ${motion.waitOnly}`}>{t('formNotReady')}</p>}
      </TransitionShell>
    );
  }

  return (
    <TransitionShell stage="form">
    {title}
    <form method="post" action={`/api/auth/${endpoint}`} onSubmit={submit} noValidate aria-busy={pending} className="space-y-6">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      {!ready && <p role="status" className={`text-sm leading-6 ${motion.waitOnly}`}>{t('formNotReady')}</p>}
      {invitation && <fieldset className="space-y-2 text-sm leading-6 text-zinc-700 dark:text-zinc-300">
        <legend className="font-medium">{t('invitationAccountChoice')}</legend>
        <label className="flex min-h-11 items-center gap-2"><input type="radio" name="invitationAccount" value="new" checked={invitationAccount === 'new'} onChange={() => setInvitationAccount('new')} disabled={pending} />{t('invitationNewAccount')}</label>
        <label className="flex min-h-11 items-center gap-2"><input type="radio" name="invitationAccount" value="existing" checked={invitationAccount === 'existing'} onChange={() => setInvitationAccount('existing')} disabled={pending} />{t('invitationExistingAccount')}</label>
        <div className={motion.guidance}>
          <p data-active={invitationAccount === 'new'} aria-hidden={invitationAccount !== 'new'} inert={invitationAccount !== 'new'}>{t('invitationNewAccountHelp')}</p>
          <p data-active={invitationAccount === 'existing'} aria-hidden={invitationAccount !== 'existing'} inert={invitationAccount !== 'existing'}>{t('invitationExistingAccountHelp')}</p>
        </div>
      </fieldset>}
      {!setsPassword && (
        <div className="space-y-2">
          <label htmlFor={`${id}-email`} className="block text-sm font-medium">{t('email')}</label>
          <input
            id={`${id}-email`} name="email" type="email" required maxLength={320}
            autoComplete={mode === 'login' ? 'username' : 'email'} autoCapitalize="none" autoCorrect="off"
            spellCheck={false} inputMode="email" enterKeyHint={mode === 'login' ? 'next' : 'send'}
            disabled={pending} aria-invalid={Boolean(fieldErrors.email)}
            aria-describedby={fieldErrors.email ? `${id}-email-error` : undefined} className={inputClass}
          />
          <TransitionShell stage={fieldErrors.email ?? 'clear'}>{fieldErrors.email && <p id={`${id}-email-error`} role="alert" className={errorClass}>{t(fieldErrors.email)}</p>}</TransitionShell>
        </div>
      )}
      {mode !== 'forgot' && (
        <div className="space-y-2">
          <label htmlFor={`${id}-password`} className="block text-sm font-medium">{t(setsPassword && !invitation ? 'newPassword' : 'password')}</label>
          <div className="relative">
            <input
              id={`${id}-password`} name="password" type={showPassword ? 'text' : 'password'} required
              autoComplete={setsPassword ? 'new-password' : 'current-password'} autoCapitalize="none"
              autoCorrect="off" spellCheck={false} enterKeyHint={setsPassword ? 'next' : 'go'} disabled={pending}
              aria-invalid={Boolean(fieldErrors.password)} onKeyUp={trackCapsLock}
              aria-describedby={[setsPassword ? `${id}-password-help` : '', capsLockOn ? `${id}-capslock-warning` : '', fieldErrors.password ? `${id}-password-error` : ''].filter(Boolean).join(' ') || undefined}
              className={`${inputClass} block pr-14`}
            />
            <button
              type="button" onClick={() => setShowPassword((shown) => !shown)} disabled={!ready || pending}
              aria-pressed={showPassword} aria-controls={setsPassword ? `${id}-password ${id}-confirmPassword` : `${id}-password`}
              aria-label={t(showPassword ? 'hidePassword' : 'showPassword')}
              title={t(showPassword ? 'hidePassword' : 'showPassword')}
              className={`absolute inset-y-0 right-0 inline-flex min-h-11 w-12 touch-manipulation select-none items-center justify-center rounded-[var(--native-radius-small)] text-zinc-700 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent disabled:opacity-60 dark:text-zinc-300 ${motion.press}`}
            >
              {showPassword ? <EyeSlash size={18} {...icon} /> : <Eye size={18} {...icon} />}
            </button>
          </div>
          {setsPassword && <p id={`${id}-password-help`} className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('passwordRequirements')}</p>}
          <TransitionShell stage={capsLockOn ? 'on' : 'off'}>{capsLockOn && <p id={`${id}-capslock-warning`} role="status" className="text-sm leading-6 font-medium text-zinc-700 dark:text-zinc-300">{t('capsLockOn')}</p>}</TransitionShell>
          <TransitionShell stage={fieldErrors.password ?? 'clear'}>{fieldErrors.password && <p id={`${id}-password-error`} role="alert" className={errorClass}>{t(fieldErrors.password)}</p>}</TransitionShell>
        </div>
      )}
      {setsPassword && (
        <div className="space-y-2">
          <label htmlFor={`${id}-confirmPassword`} className="block text-sm font-medium">{t(invitation ? 'confirmInvitationPassword' : 'confirmPassword')}</label>
          <input
            id={`${id}-confirmPassword`} name="confirmPassword" type={showPassword ? 'text' : 'password'} required
            autoComplete="new-password" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            enterKeyHint="done" disabled={pending} aria-invalid={Boolean(fieldErrors.confirmPassword)} onKeyUp={trackCapsLock}
            aria-describedby={[capsLockOn ? `${id}-capslock-warning` : '', fieldErrors.confirmPassword ? `${id}-confirmPassword-error` : ''].filter(Boolean).join(' ') || undefined}
            className={inputClass}
          />
          <TransitionShell stage={fieldErrors.confirmPassword ?? 'clear'}>{fieldErrors.confirmPassword && <p id={`${id}-confirmPassword-error`} role="alert" className={errorClass}>{t(fieldErrors.confirmPassword)}</p>}</TransitionShell>
        </div>
      )}
      {invitation && (
        <section aria-labelledby={`${id}-privacy-title`} className="space-y-3 border-y border-zinc-300 py-5 dark:border-zinc-700">
          <details>
            <summary id={`${id}-privacy-title`} className="cursor-pointer text-sm font-medium">{privacy('title')}</summary>
            <div className="mt-3 space-y-3">
              <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{privacy('summary')}</p>
              <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{privacy('rights')}</p>
            </div>
          </details>
          <div className="flex gap-3 pt-2">
            <input
              id={`${id}-privacyAccepted`} name="privacyAccepted" type="checkbox" required disabled={pending}
              aria-invalid={privacyMissing} aria-describedby={privacyMissing ? `${id}-privacy-error` : undefined}
              className="mt-0.5 size-5 shrink-0 touch-manipulation accent-accent"
            />
            <label htmlFor={`${id}-privacyAccepted`} className="text-sm leading-6">{privacy('acknowledge')}</label>
          </div>
          <TransitionShell stage={privacyMissing ? 'missing' : 'clear'}>{privacyMissing && <p id={`${id}-privacy-error`} role="alert" className={errorClass}>{privacy('required')}</p>}</TransitionShell>
        </section>
      )}
      <TransitionShell stage={error ?? 'clear'}>{error && (
        <p ref={feedback} tabIndex={-1} role="alert" className={`${errorClass} focus:outline-none`}>
          {error === 'loginLocked' || error === 'loginClientLimited' ? t(error, { minutes: lockMinutes }) : t(error)}
        </p>
      )}</TransitionShell>
      {error === 'loginLocked' && <a href="/forgot-password" className={linkClass}>{t('loginLockedReset')}</a>}
      <p role="status" className="sr-only">{pending ? t('working') : ''}</p>
      <button
        ref={submitButton} {...(mode === 'login' ? submitPress : {})} data-native-press={mode === 'login' ? '' : undefined}
        type="submit" disabled={!ready || pending} aria-busy={pending} aria-label={t(mode === 'login' ? 'signIn' : mode === 'forgot' ? 'sendResetLink' : invitation ? 'acceptInvitation' : 'savePassword')}
        className={`min-h-12 w-full touch-manipulation select-none rounded-[var(--native-radius-small)] bg-accent px-4 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60 aria-busy:cursor-wait ${mode === 'login' ? 'inline-flex items-center justify-center gap-2' : motion.press}`}
      >
        {mode === 'login' && <SignIn size={20} {...icon} />}
        {pending ? <span aria-hidden="true" className={motion.waitSwap}><span className={motion.waitInitial}>{t(mode === 'login' ? 'signIn' : mode === 'forgot' ? 'sendResetLink' : invitation ? 'acceptInvitation' : 'savePassword')}</span><span className={motion.waitIndicator}>{t('working')}</span></span> : t(mode === 'login' ? 'signIn' : mode === 'forgot' ? 'sendResetLink' : invitation ? 'acceptInvitation' : 'savePassword')}
      </button>
      {invitation && google && (
        <button
          type="button" onClick={continueWithGoogle} disabled={!ready || pending}
          className={`flex min-h-12 w-full touch-manipulation select-none items-center justify-center gap-2 rounded-[6px] border border-zinc-500 px-4 py-3 text-base font-medium hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60 ${motion.press}`}
        >
          <GoogleLogo size={20} {...icon} />
          {t('continueWithGoogle')}
        </button>
      )}
      <div>
        <a href={mode === 'login' ? '/forgot-password' : '/login'} className={linkClass}>
          {t(mode === 'login' ? 'forgotLink' : 'backToLogin')}
        </a>
      </div>
    </form>
    </TransitionShell>
  );
}
