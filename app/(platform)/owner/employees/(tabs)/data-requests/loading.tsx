import { ListRow } from '@/components/skeletons/list-row';
import { TextLine } from '@/components/skeletons/text-line';
import { useTranslations } from 'next-intl';

/** Skeleton for /owner/employees/data-requests — the erasure log. */
export default function OwnerGdprLoading() {
  const t = useTranslations('Shell');
  return (
    <section aria-busy aria-label={t('loading')}>
      <TextLine className="mt-8 h-6 w-48" />
      <TextLine className="mt-3 h-4 w-80" />

      <section className="mt-10">
        <TextLine className="h-5 w-40" />
        <ul className="mt-5 divide-y divide-zinc-300 dark:divide-zinc-700">
          <ListRow />
          <ListRow />
        </ul>
      </section>
    </section>
  );
}
