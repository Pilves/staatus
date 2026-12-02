import { getTranslations } from 'next-intl/server';
import { Pulse } from '@/components/skeletons/pulse';
import { RosterGrid } from '@/components/skeletons/roster-grid';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /owner/periods — the heading, the month toolbar, then the roster. */
export default async function OwnerPeriodsLoading() {
  const t = await getTranslations('M18Schedule');
  return (
    <main aria-busy aria-label={t('loading')}>
      <div className="flex min-h-10 items-center gap-4"><TextLine className="h-7 w-32" /><TextLine className="h-4 w-40" /></div>
      <div className="my-3 flex items-center gap-3">
        <Pulse className="h-9 w-9" /><Pulse className="h-9 w-9" /><TextLine className="h-5 w-36" />
        <Pulse className="ml-auto h-10 w-36 rounded-lg" />
      </div>
      <RosterGrid />
    </main>
  );
}
