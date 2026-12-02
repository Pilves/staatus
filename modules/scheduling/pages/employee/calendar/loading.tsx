import { TextLine } from '@/components/skeletons/text-line';
import { getTranslations } from 'next-intl/server';

/** Skeleton for /employee/calendar: the team grid. */
export default async function EmployeeCalendarLoading() {
  const t = await getTranslations('M18EmployeeHome');
  return (
    <main aria-busy aria-label={t('loadingTeam')}>
      <TextLine className="h-3 w-28" />
      <div className="mt-3 overflow-hidden rounded-md border border-zinc-300 dark:border-zinc-700">
        <div className="flex gap-4 border-b border-zinc-300 p-3 dark:border-zinc-700">
          <TextLine className="h-6 w-20 shrink-0" />
          <TextLine className="h-6 w-full" />
        </div>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex gap-4 border-b border-zinc-300 p-3 last:border-b-0 dark:border-zinc-700">
            <TextLine className="h-4 w-20 shrink-0" />
            <TextLine className="h-4 w-full" />
          </div>
        ))}
      </div>
    </main>
  );
}
