'use client';

import { useTranslations } from 'next-intl';
import { Menu } from '@/components/kit/menu';
import { useFormSubmit } from '../kit/form-kit';

/**
 * The ⋯ behind a People row: Edit, and Invite or Send again for someone whose
 * invitation has not been accepted. The send is the same call
 * the person page makes; a failure is read out under the row.
 */
export function PersonMenu({ employeeId, name, invite }: {
  employeeId: string;
  name: string;
  /** Which invite action the row carries, if any. */
  invite: 'invite' | 'inviteAgain' | null;
}) {
  const t = useTranslations('OwnerEmployees');
  const { pending, error, feedback, send } = useFormSubmit();
  return (
    <>
      <Menu
        label={t('actionsFor', { name })}
        items={[
          // Straight to the page with its edit panel open (`?edit=1`, the panel's own URL state).
          { label: t('edit'), href: `/owner/employees/${employeeId}?edit=1` },
          ...(invite ? [{ label: t(pending ? 'inviteSending' : invite), onSelect: () => send(`/api/owner/employees/${employeeId}/invitation`, {}, 'invitation') }] : []),
        ]}
      />
      {error && (
        <p ref={feedback} tabIndex={-1} role="alert" className="basis-full pb-2 text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
          {t(error)}
        </p>
      )}
    </>
  );
}
