import { FormBlock } from '@/components/skeletons/form-block';
import { ListRow } from '@/components/skeletons/list-row';
import { Pulse } from '@/components/skeletons/pulse';
import { TextLine } from '@/components/skeletons/text-line';
import { useTranslations } from 'next-intl';

/** Skeleton for /employee/leave — heading, the days-off calendar, then the request form and list. */
export default function EmployeeLeaveLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <TextLine className="h-8 w-40" />
      <TextLine className="mt-3 h-4 w-72" />

      <section className="mt-10">
        <TextLine className="h-5 w-32" />
        <TextLine className="mt-1 h-4 w-72" />
        <div className="mt-6 max-w-sm">
          <div className="flex items-center justify-between">
            <Pulse className="h-11 w-11" />
            <TextLine className="h-5 w-28" />
            <Pulse className="h-11 w-11" />
          </div>
          <div className="mt-2 grid grid-cols-7 gap-1">
            {Array.from({ length: 35 }, (_, i) => <Pulse key={i} className="aspect-square w-full" />)}
          </div>
        </div>
      </section>

      <section className="mt-10 border-t border-zinc-300 pt-8 dark:border-zinc-700">
        <TextLine className="mb-6 h-5 w-36" />
        <FormBlock />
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
