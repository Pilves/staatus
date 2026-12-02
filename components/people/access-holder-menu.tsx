'use client';

import { useTranslations } from 'next-intl';
import { Menu } from '@/components/kit/menu';
import { useFormSubmit } from '../kit/form-kit';

/** Remove access for someone with no person record, behind a confirm naming them. */
export function AccessHolderMenu({ userId, email }: { userId: string; email: string }) {
  const t = useTranslations('OwnerManagers');
  const { error, feedback, sendDelete } = useFormSubmit();
  return (
    <div className="flex flex-col items-end">
      <Menu label={t('holderMenu', { email })} items={[{
        label: t('removeAccess'),
        danger: { question: t('removeQuestion', { email }), confirm: t('removeAccess') },
        onSelect: () => void sendDelete(`/api/owner/access/${encodeURIComponent(userId)}`),
      }]} />
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="max-w-xs text-right text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p>}
    </div>
  );
}
