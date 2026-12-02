import { ListRow } from '@/components/skeletons/list-row';
import { TextLine } from '@/components/skeletons/text-line';
import { useTranslations } from 'next-intl';

/** Skeleton for /owner/employees/table — the table's rows. */
export default function PeopleTableLoading() {
  const t = useTranslations('Shell');
  return (
    <section aria-busy aria-label={t('loading')}>
      <ul className="mt-6 divide-y divide-zinc-300 dark:divide-zinc-700">
        <ListRow />
        <ListRow />
        <ListRow />
        <ListRow />
      </ul>
    </section>
  );
}
