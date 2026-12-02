'use client';

import { useTranslations } from 'next-intl';
import { PencilSimple, Trash } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { Menu } from '@/components/kit/menu';
import { useFormSubmit } from '@/components/kit/form-kit';

/**
 * A Setup row's `⋯`: Edit opens the row's panel through the
 * URL, Remove asks inside the popover and then calls the existing DELETE.
 * A refused remove (still referenced) is said under the row.
 */
// What a blocked delete can be referenced by, across locations/roles/certifications;
// only the counts a given row's endpoint can actually return come back non-zero.
const referenceKinds = ['employees', 'periods', 'targets', 'overrides', 'shifts', 'rates'] as const;

export function RowMenu({ name, editHref, editLabel, removeEndpoint }: { name: string; editHref?: string; editLabel?: string; removeEndpoint: string }) {
  const t = useTranslations('OwnerSetup');
  const { error, errorDetail, feedback, sendDelete } = useFormSubmit();

  const counts = errorDetail?.counts as Partial<Record<typeof referenceKinds[number], number>> | undefined;
  const detail = referenceKinds
    .map((kind) => counts?.[kind] && t(`referenced.${kind}`, { count: counts[kind] }))
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="flex flex-col items-end">
      <Menu
        label={t('rowActions', { name })}
        showTitle
        items={[
          ...(editHref ? [{ label: editLabel ?? t('edit'), icon: <PencilSimple size={18} {...icon} />, href: editHref }] : []),
          {
            label: t('remove'),
            icon: <Trash size={18} {...icon} />,
            danger: { question: t('removeQuestion', { name }), confirm: t('remove') },
            onSelect: () => sendDelete(removeEndpoint),
          },
        ]}
      />
      {error && (
        <p ref={feedback} tabIndex={-1} role="alert" className="max-w-xs text-right text-sm leading-6 text-red-700 focus:outline-none dark:text-red-300">
          {error === 'referenced' ? t('removeReferenced', { detail: detail || t('removeReferencedFallbackDetail') })
            : t(error === 'unavailable' ? 'removeUnavailable' : 'removeFailed')}
        </p>
      )}
    </div>
  );
}
