'use client';

import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslations } from 'next-intl';
import { Menu, type MenuItem } from '@/components/kit/menu';
import { secondaryButtonClass, useFormSubmit } from '../kit/form-kit';

/**
 * The person page's data actions: export, and an erasure request behind a
 * confirm in its popover. People › Data requests (`/owner/employees/data-requests`) stays
 * the log; this is where a request is recorded. `canExport` is false for a
 * location manager when the person also works elsewhere.
 */
export function PersonMenu({ employeeId, name, requested, canExport = true }: { employeeId: string; name: string; requested: boolean; canExport?: boolean }) {
  const t = useTranslations('Gdpr');
  const { error, feedback, send } = useFormSubmit();
  const items: MenuItem[] = requested ? [] : [{
    label: t('request'),
    danger: { question: t('requestQuestion', { name }), confirm: t('requestConfirm') },
    onSelect: () => send('/api/owner/gdpr/requests', { employeeId }, 'request'),
  }];

  if (!canExport && !items.length) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
      {canExport && <a href={`/api/owner/employees/${encodeURIComponent(employeeId)}/export`} download className="inline-flex min-h-11 items-center text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{t('download')}</a>}
      {items.length > 0 && <Menu sensitive label={t('menuLabel', { name })} trigger={t('deleteData')} triggerClassName={secondaryButtonClass} items={items} />}
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="basis-full text-right text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p>}
    </div>
  );
}

type PendingErasureAction = 'erase' | 'withdraw';

/**
 * The two actions on an open request: erase
 * now, or withdraw a request filed on the wrong person. Both are significant
 * enough to ask twice, so both get a named confirm step naming `name` — the
 * single most irreversible moment on the page should not read as generic.
 *
 * Withdrawing only marks the request record; it never touches anonymisation
 * and can never un-erase (`withdrawErasureRequest` in lib/gdpr/requests.ts
 * guards on `fulfilledAt` being null, so a fulfilled request cannot reach
 * this action in the first place).
 *
 * `canErase` and `canWithdraw` narrow them for a location manager:
 * they erase only someone the owner-only rule leaves to them, and withdraw only
 * such a person's request that they filed themselves.
 */
export function ErasureActions({ requestId, name, canErase = true, canWithdraw = true }: { requestId: string; name: string; canErase?: boolean; canWithdraw?: boolean }) {
  const t = useTranslations('Gdpr');
  const { pending, saved, error, feedback, send, sendDelete } = useFormSubmit();
  const [confirming, setConfirming] = useState<PendingErasureAction | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const eraseRef = useRef<HTMLButtonElement>(null);
  const withdrawRef = useRef<HTMLButtonElement>(null);

  function ask(action: PendingErasureAction) {
    flushSync(() => setConfirming(action));
    // The warning and Confirm/Cancel replace the triggers; Cancel is the safe
    // focus, mirroring Menu's own danger pattern (components/kit/menu.tsx).
    cancelRef.current?.focus();
  }

  function cancel() {
    const action = confirming;
    flushSync(() => setConfirming(null));
    (action === 'erase' ? eraseRef : withdrawRef).current?.focus();
  }

  if (saved && !pending) {
    return (
      <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">
        {t(confirming === 'withdraw' ? 'withdrawn' : 'erased')}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {confirming && (
        <p className="max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">
          {t(confirming === 'withdraw' ? 'withdrawWarning' : 'eraseWarning', { name })}
        </p>
      )}
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p>}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      <div className="flex flex-wrap gap-3">
        {confirming === 'erase' && (
          <>
            <button type="button" disabled={pending} className={secondaryButtonClass}
              onClick={() => void send(`/api/owner/gdpr/requests/${requestId}`, {}, 'request')}>
              {t(pending ? 'saving' : 'confirmErase')}
            </button>
            <button ref={cancelRef} type="button" disabled={pending} className={secondaryButtonClass}
              onClick={cancel}>{t('cancel')}</button>
          </>
        )}
        {confirming === 'withdraw' && (
          <>
            <button type="button" disabled={pending} className={secondaryButtonClass}
              onClick={() => void sendDelete(`/api/owner/gdpr/requests/${requestId}`)}>
              {t(pending ? 'saving' : 'confirmWithdraw')}
            </button>
            <button ref={cancelRef} type="button" disabled={pending} className={secondaryButtonClass}
              onClick={cancel}>{t('cancel')}</button>
          </>
        )}
        {!confirming && (
          <>
            {canErase && <button ref={eraseRef} type="button" className={secondaryButtonClass} onClick={() => ask('erase')}>{t('erase')}</button>}
            {canWithdraw && <button ref={withdrawRef} type="button" className={secondaryButtonClass} onClick={() => ask('withdraw')}>{t('withdraw')}</button>}
          </>
        )}
      </div>
    </div>
  );
}
