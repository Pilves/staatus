import styles from '@/modules/tasks/components/motion.module.css';
import { useTranslations } from 'next-intl';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /owner/tasks/[projectId]: the header line and three columns of cards. */
export default function OwnerTaskProjectLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')} data-tasks-project className="flex min-h-0 flex-1 flex-col">
      <div className={`${styles.loading} flex h-14 items-center gap-3`}>
        <TextLine className="h-6 w-48" />
        <TextLine className="h-4 w-24" />
      </div>
      <div className={`${styles.loading} flex min-h-0 flex-1 gap-3 overflow-hidden`}>
        {[0, 1, 2].map((column) => (
          <div key={column} className="w-66 flex-none space-y-2">
            <TextLine className="my-3 h-4 w-28" />
            <TextLine className="h-14 w-full rounded-lg" />
            <TextLine className="h-14 w-full rounded-lg" />
          </div>
        ))}
      </div>
      <div className="h-16 flex-none border-t border-zinc-300 dark:border-zinc-700" />
    </main>
  );
}
