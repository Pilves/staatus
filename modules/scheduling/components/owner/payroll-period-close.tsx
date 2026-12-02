'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { secondaryButtonClass, useFormSubmit } from '@/components/kit/form-kit';

const errorClass = 'text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300';

/**
 * Close or reopen one payroll period (ADR 0041), asking once first, the way
 * Remove asks on a staffing target: the question and the action in place of
 * the button, Cancel the safe focus.
 */
export function PayrollPeriodClose({ periodId, closed }: { periodId: string; closed: boolean }) {
  const t = useTranslations('OwnerPayroll');
  const { pending, error, feedback, send, clear } = useFormSubmit();
  const [confirming, setConfirming] = useState(false);
  const action = closed ? 'reopen' : 'close';

  return (
    <div className="space-y-3">
      {error && (
        <p ref={feedback} tabIndex={-1} role="alert" className={errorClass}>
          {t(error === 'periodNotEnded' || error === 'entriesOpen' ? error : 'saveFailed')}
        </p>
      )}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      {confirming
        ? (
          <div className="space-y-3">
            <p className="max-w-prose text-sm leading-6 font-medium">{t(`${action}Question`)}</p>
            <div className="flex flex-wrap gap-3">
              <button type="button" disabled={pending} className={secondaryButtonClass}
                onClick={() => void send('/api/owner/payroll/periods', { periodId, closed: !closed }, 'period', () => setConfirming(false), 'PUT')}>
                {t(pending ? 'saving' : action)}
              </button>
              <button type="button" disabled={pending} autoFocus className={secondaryButtonClass} onClick={() => setConfirming(false)}>
                {t('cancel')}
              </button>
            </div>
          </div>
        )
        : (
          <button type="button" className={secondaryButtonClass} onClick={() => { setConfirming(true); clear(); }}>
            {t(action)}
          </button>
        )}
    </div>
  );
}
