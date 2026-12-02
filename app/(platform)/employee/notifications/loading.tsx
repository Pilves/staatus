import { ListRow } from '@/components/skeletons/list-row';
import { TextLine } from '@/components/skeletons/text-line';
import { useTranslations } from 'next-intl';

/** Skeleton for /employee/notifications — back link, heading, notification list. */
export default function EmployeeNotificationsLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <TextLine className="h-8 w-44" />
      <TextLine className="mt-3 h-4 w-72" />

      <ul className="mt-8 divide-y divide-zinc-300 dark:divide-zinc-700">
        <ListRow />
        <ListRow />
        <ListRow />
        <ListRow />
      </ul>
    </main>
  );
}
