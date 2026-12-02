import { FormBlock } from '@/components/skeletons/form-block';
import { ListRow } from '@/components/skeletons/list-row';
import { TextLine } from '@/components/skeletons/text-line';
import { useTranslations } from 'next-intl';

/** Skeleton for /owner/attendance/period — range filter and per-employee totals. */
export default function OwnerAttendancePeriodLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <TextLine className="h-8 w-64" />
      <TextLine className="mt-3 h-4 w-96" />

      <section className="mt-10">
        <TextLine className="mb-6 h-5 w-24" />
        <FormBlock />
      </section>

      <section className="mt-10">
        <TextLine className="h-5 w-40" />
        <ul className="mt-5 divide-y divide-zinc-300 dark:divide-zinc-700">
          <ListRow />
          <ListRow />
          <ListRow />
        </ul>
      </section>
    </main>
  );
}
