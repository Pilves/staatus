import { ListRow } from '@/components/skeletons/list-row';
import { Pulse } from '@/components/skeletons/pulse';
import { TextLine } from '@/components/skeletons/text-line';
import { useTranslations } from 'next-intl';

/** Skeleton for /employee/attendance — one state line, one button, today's shift list. */
export default function EmployeeAttendanceLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <TextLine className="h-8 w-44" />
      <TextLine className="mt-3 h-4 w-64" />

      <section className="mt-10">
        <Pulse className="h-8 w-56" />
        <Pulse className="mt-6 h-12 w-full sm:w-40" />
      </section>

      <section className="mt-10">
        <TextLine className="h-5 w-32" />
        <ul className="mt-5 divide-y divide-zinc-300 dark:divide-zinc-700">
          <ListRow />
          <ListRow />
        </ul>
      </section>
    </main>
  );
}
