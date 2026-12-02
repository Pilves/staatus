import { useTranslations } from 'next-intl';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /employee/tasks/[taskId]: the back link, the title and its facts, then the notes. */
export default function EmployeeTaskLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <TextLine className="h-4 w-24" />
      <TextLine className="mt-6 h-8 w-64" />
      <TextLine className="mt-3 h-4 w-48" />
      <TextLine className="mt-10 h-4 w-20" />
      <TextLine className="mt-3 h-4 w-72" />
      <TextLine className="mt-2 h-4 w-56" />
    </main>
  );
}
