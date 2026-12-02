'use client';

import { useTranslations } from 'next-intl';
import { Menu } from '@/components/kit/menu';
import { useFormSubmit } from '@/components/kit/form-kit';

/** A token row's `⋯`: Revoke asks inside the popover, then calls DELETE; the page refreshes to show the row as revoked. */
export function ApiTokenRevoke({ id, name }: { id: string; name: string }) {
  const t = useTranslations('ApiTokens');
  const { error, feedback, sendDelete } = useFormSubmit();
  return (
    <div className="flex flex-col items-end">
      <Menu
        label={t('rowActions', { name })}
        items={[{
          label: t('revoke'),
          danger: { question: t('revokeQuestion', { name }), confirm: t('revoke') },
          onSelect: () => sendDelete(`/api/owner/api-tokens/${id}`),
        }]}
      />
      {error && (
        <p ref={feedback} tabIndex={-1} role="alert" className="max-w-xs text-right text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
          {t('revokeFailed')}
        </p>
      )}
    </div>
  );
}
