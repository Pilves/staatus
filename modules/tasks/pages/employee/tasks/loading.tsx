import { useTranslations } from 'next-intl';
import { ListRow } from '@/components/skeletons/list-row';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /employee/tasks: the title, a group heading and its rows. */
export default function EmployeeTasksLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <TextLine className="mb-6 h-8 w-40" />
      <TextLine className="h-4 w-28" />
      <ul className="mt-1 divide-y divide-zinc-300 dark:divide-zinc-700">
        <ListRow />
        <ListRow />
        <ListRow />
      </ul>
    </main>
  );
}
