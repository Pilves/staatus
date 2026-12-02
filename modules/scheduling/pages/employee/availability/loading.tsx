import { useTranslations } from 'next-intl';
import { ListRow } from '@/components/skeletons/list-row';
import { Pulse } from '@/components/skeletons/pulse';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /employee/availability — heading, the two add buttons, the entries list. */
export default function EmployeeAvailabilityLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <TextLine className="h-8 w-48" />
      <TextLine className="mt-3 h-4 w-80" />
      <div className="mt-8 flex flex-wrap gap-3">
        <Pulse className="h-11 w-32" />
        <Pulse className="h-11 w-36" />
      </div>
      <section className="mt-10">
        <TextLine className="h-5 w-32" />
        <ul className="mt-3 divide-y divide-zinc-300 dark:divide-zinc-700">
          <ListRow />
          <ListRow />
          <ListRow />
        </ul>
      </section>
    </main>
  );
}
