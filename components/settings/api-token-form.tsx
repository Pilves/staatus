'use client';

import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { usePanelDirty, usePanelPending } from '@/components/kit/panel';
import { CopyAddress } from '@/components/landing/copy-address';
import { apiTokenLifetimes, type ApiScope } from '@/lib/auth/api-token-scopes';
import { buttonClass, checkboxClass, checkboxLabelClass, fieldClass, helpClass, labelClass, selectClass, useFormSubmit } from '../kit/form-kit';

/**
 * Create an API token. After the save the panel shows the plain
 * token once with a copy button; it is not stored anywhere readable and the
 * list only ever shows the prefix.
 */
export function ApiTokenForm({ availableScopes }: { availableScopes: readonly ApiScope[] }) {
  const t = useTranslations('ApiTokens');
  const id = useId();
  const { pending, error, feedback, send, clear } = useFormSubmit();
  const setPanelPending = usePanelPending();
  const submitting = useRef(false);
  const [settled, setSettled] = useState(0);
  useLayoutEffect(() => {
    if (settled) { submitting.current = false; setPanelPending(false); }
  }, [settled, setPanelPending]);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiScope[]>([]);
  const [expiresInDays, setExpiresInDays] = useState<string>('90');
  const [issued, setIssued] = useState<string | null>(null);
  const markSaved = usePanelDirty(issued === null && (name !== '' || scopes.length > 0));

  function toggle(scope: ApiScope, on: boolean) {
    setScopes((current) => (on ? [...current, scope] : current.filter((s) => s !== scope)));
    clear();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setPanelPending(true);
    try {
      await send('/api/owner/api-tokens', {
        name, scopes, expiresInDays: expiresInDays === 'never' ? null : Number(expiresInDays),
      }, null, (record) => {
        markSaved();
        setIssued((record as { token: string }).token);
      });
    } finally {
      setSettled(value => value + 1);
    }
  }

  if (issued !== null) {
    return (
      <div className="space-y-4">
        <p role="status" className="text-sm leading-6">{t('issued')}</p>
        <p className="rounded-md border border-zinc-300 bg-zinc-100 p-3 font-mono text-sm [overflow-wrap:anywhere] dark:border-zinc-700 dark:bg-zinc-900">{issued}</p>
        <CopyAddress address={issued} label={t('copy')} copied={t('copied')} error={t('copyFailed')} />
        <p className={helpClass}>{t('shownOnce')}</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} aria-busy={pending} className="space-y-5">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="space-y-2">
        <label htmlFor={`${id}-name`} className={labelClass}>{t('name')}</label>
        <input id={`${id}-name`} name="name" type="text" required maxLength={100} disabled={pending} value={name} aria-describedby={`${id}-name-help`} onChange={(event) => { setName(event.target.value); clear(); }} className={fieldClass} />
        <p id={`${id}-name-help`} className={helpClass}>{t('nameHelp')}</p>
      </div>
      <fieldset className="space-y-1">
        <legend className={labelClass}>{t('scopes')}</legend>
        <p className={helpClass}>{t('scopesHelp')}</p>
        {availableScopes.map((scope) => (
          <label key={scope} className={checkboxLabelClass}>
            <input type="checkbox" name="scopes" value={scope} checked={scopes.includes(scope)} disabled={pending} onChange={(event) => toggle(scope, event.target.checked)} className={checkboxClass} />
            <span><span className="font-mono text-sm">{scope}</span> <span className={helpClass}>— {t(`scope.${scope.replace(':', '_')}`)}</span></span>
          </label>
        ))}
      </fieldset>
      <div className="space-y-2">
        <label htmlFor={`${id}-expiry`} className={labelClass}>{t('expiry')}</label>
        <select id={`${id}-expiry`} name="expiresInDays" disabled={pending} value={expiresInDays} onChange={(event) => setExpiresInDays(event.target.value)} className={selectClass}>
          {apiTokenLifetimes.map((days) => <option key={days} value={days}>{t('expiryDays', { days })}</option>)}
          <option value="never">{t('expiryNever')}</option>
        </select>
      </div>
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error === 'invalidRequest' && scopes.length === 0 ? 'noScopes' : error === 'unavailable' ? 'unavailable' : 'failed')}</p>}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      <button type="submit" disabled={pending} aria-busy={pending} className={buttonClass}>{t(pending ? 'saving' : 'submit')}</button>
    </form>
  );
}
