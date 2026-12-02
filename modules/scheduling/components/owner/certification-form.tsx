'use client';

import { useId, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { usePanel, usePanelDirty } from '@/components/kit/panel';
import { buttonClass, fieldClass, labelClass, useFormSubmit } from '../../../../components/kit/form-kit';

type Certification = { id: string; name: string };

export function CertificationForm({ certification }: { certification?: Certification }) {
  const t = useTranslations('OwnerCertifications');
  const id = useId();
  const { pending, saved, error, feedback, send, clear } = useFormSubmit();
  const { close } = usePanel();
  const [name, setName] = useState(certification?.name ?? '');
  usePanelDirty(name !== (certification?.name ?? ''));
  const endpoint = certification ? `/api/owner/certifications/${certification.id}` : '/api/owner/certifications';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (certification) {
      await send(endpoint, { name }, 'certification', close, 'PATCH');
    } else {
      await send('/api/owner/certifications', { name }, 'certification', () => { setName(''); close(); });
    }
  }

  return (
    <form onSubmit={submit} aria-busy={pending} className="space-y-5">
      <noscript><p className="text-sm leading-6">{t('javascriptRequired')}</p></noscript>
      <div className="max-w-md space-y-2">
        <label htmlFor={`${id}-name`} className={labelClass}>{t('name')}</label>
        <input id={`${id}-name`} name="name" type="text" required maxLength={100} disabled={pending} value={name}
          onChange={(event) => { setName(event.target.value); clear(); }} className={fieldClass} />
      </div>
      {error && <p ref={feedback} tabIndex={-1} role="alert" className="text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">{t(error)}</p>}
      {saved && !pending && <p ref={feedback} tabIndex={-1} role="status" className="text-sm leading-6 text-zinc-700 focus:outline-none dark:text-zinc-300">{t(certification ? 'updated' : 'created')}</p>}
      <p role="status" className="sr-only">{pending ? t('saving') : ''}</p>
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={pending} aria-busy={pending} className={buttonClass}>{t(pending ? 'saving' : certification ? 'update' : 'create')}</button>
      </div>
    </form>
  );
}
