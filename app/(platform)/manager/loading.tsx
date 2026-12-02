import { getTranslations } from 'next-intl/server';
import { Pulse } from '@/components/skeletons/pulse';
import { TextLine } from '@/components/skeletons/text-line';

export default async function ManagerLoading() {
  const t = await getTranslations('M18Shared');
  return (
    <main data-schedule-view aria-busy aria-label={t('loading')}>
      <TextLine className="h-8 w-56 max-w-full" />
      <TextLine className="mt-3 h-4 w-40" />
      <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div>
          <div className="mb-4 flex justify-between gap-4">
            <Pulse className="h-11 w-24" /><Pulse className="h-11 w-40" />
          </div>
          <div className="grid grid-cols-7 gap-px overflow-hidden rounded-md border border-zinc-300 dark:border-zinc-700">
            {Array.from({ length: 35 }, (_, index) => <Pulse key={index} className="h-16 rounded-none! sm:h-24" />)}
          </div>
        </div>
        <div className="space-y-5">
          <TextLine className="h-6 w-40" />
          <TextLine className="h-4 w-48" />
          <TextLine className="h-4 w-32" />
        </div>
      </div>
    </main>
  );
}
