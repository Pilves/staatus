'use client';

import { useTranslations } from 'next-intl';
import { Menu } from '@/components/kit/menu';
import { useFormSubmit } from '@/components/kit/form-kit';

/** Disconnect one app, or all of them: asks inside the popover, then calls DELETE and the page refreshes. */
export function ConnectedAppRevoke({ endpoint, label, question, action }: { endpoint: string; label: string; question: string; action: string }) {
  const t = useTranslations('EmployeeAgents');
  const { error, feedback, sendDelete } = useFormSubmit();
  return (
    <div className="flex flex-col items-end">
      <Menu label={label} items={[{ label: action, danger: { question, confirm: action }, onSelect: () => sendDelete(endpoint) }]} />
      {error && (
        <p ref={feedback} tabIndex={-1} role="alert" className="max-w-xs text-right text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
          {t('revokeFailed')}
        </p>
      )}
    </div>
  );
}
