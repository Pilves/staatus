import { useTranslations } from 'next-intl';
import { Pulse } from '@/components/skeletons/pulse';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /owner/locations/[locationId]/staffing — back link, heading with its button, the week table. */
export default function OwnerStaffingLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <TextLine className="h-11 w-32" />
      <div className="mt-2 flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <TextLine className="h-8 w-64" />
        <Pulse className="h-11 w-36" />
      </div>
      <div className="mt-8 grid grid-cols-[7rem_repeat(7,minmax(0,1fr))] gap-2 sm:grid-cols-[11rem_repeat(7,minmax(0,1fr))]">
        {Array.from({ length: 32 }, (_, i) => <Pulse key={i} className={i < 8 ? 'h-4' : 'h-10'} />)}
      </div>
    </main>
  );
}
