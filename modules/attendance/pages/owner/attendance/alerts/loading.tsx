import { FormBlock } from '@/components/skeletons/form-block';
import { TextLine } from '@/components/skeletons/text-line';
import { useTranslations } from 'next-intl';

/** Skeleton for /owner/attendance/alerts — the heading and one location's switches. */
export default function OwnerAttendanceAlertsLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <TextLine className="h-8 w-48" />
      <TextLine className="mt-3 h-4 w-96 max-w-full" />
      <section className="mt-10 border-t border-zinc-300 pt-8 dark:border-zinc-700">
        <TextLine className="mb-6 h-5 w-32" />
        <FormBlock />
      </section>
    </main>
  );
}
