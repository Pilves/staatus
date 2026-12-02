import styles from '@/modules/tasks/components/motion.module.css';
import { useTranslations } from 'next-intl';
import { ListRow } from '@/components/skeletons/list-row';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /owner/tasks: the title and a group of project rows. */
export default function OwnerTasksLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <div className={styles.loading}>
        <TextLine className="h-8 w-40" />
        <TextLine className="mt-10 h-4 w-32" />
        <ul className="mt-2 divide-y divide-zinc-300 dark:divide-zinc-700">
          <ListRow />
          <ListRow />
          <ListRow />
        </ul>
      </div>
    </main>
  );
}
