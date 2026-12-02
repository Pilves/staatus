import { getTranslations } from 'next-intl/server';
import { Pulse } from '@/components/skeletons/pulse';
import { TextLine } from '@/components/skeletons/text-line';

/**
 * Period identity and actions, compact navigation, then a phone agenda or
 * desktop people/week table. Keep the same wide frame as the loaded page.
 */
export default async function OwnerPeriodLoading() {
  const t = await getTranslations('M18Schedule');
  return (
    <main data-schedule-view aria-busy aria-label={t('loading')}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div>
          <TextLine className="h-8 w-72 max-w-full" />
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <TextLine className="h-5 w-16" />
            <TextLine className="h-5 w-40" />
          </div>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Pulse className="h-12 w-full sm:w-48" />
          <Pulse className="h-12 w-36" />
          <Pulse className="h-12 w-24" />
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-b border-zinc-300 pb-3 dark:border-zinc-700">
        <Pulse className="h-11 w-full sm:w-64" />
        <Pulse className="h-11 w-36" />
        <Pulse className="h-11 w-32" />
      </div>
      <div className="grid grid-cols-7 border-b border-zinc-300 dark:border-zinc-700">
        {Array.from({ length: 7 }, (_, i) => <div key={i} className="px-2 py-5"><Pulse className="h-8 w-full" /></div>)}
      </div>
      <div className="mt-4 lg:hidden">
        <TextLine className="h-5 w-56" />
        <Pulse className="mt-4 h-20 w-full" />
        <Pulse className="mt-2 h-20 w-full" />
      </div>
      <div className="mt-3 hidden grid-cols-[10rem_repeat(7,minmax(0,1fr))] gap-2 lg:grid">
        {Array.from({ length: 24 }, (_, i) => <Pulse key={i} className="h-16 w-full" />)}
      </div>
    </main>
  );
}
