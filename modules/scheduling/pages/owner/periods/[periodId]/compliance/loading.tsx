import { getTranslations } from 'next-intl/server';
import { Pulse } from '@/components/skeletons/pulse';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /owner/periods/[periodId]/compliance — back link, heading, subject, verdict, then the lists. */
export default async function OwnerComplianceLoading() {
  const t = await getTranslations('Compliance');
  return (
    <main aria-busy aria-label={t('heading')}>
      <TextLine className="h-5 w-32" />
      <TextLine className="mt-4 h-8 w-64 max-w-full" />
      <TextLine className="mt-3 h-5 w-80 max-w-full" />
      <TextLine className="mt-6 h-6 w-96 max-w-full" />
      <div className="mt-10 space-y-3">
        <TextLine className="h-6 w-40" />
        <Pulse className="h-16 w-full" />
        <Pulse className="h-16 w-full" />
        <Pulse className="h-16 w-full" />
      </div>
    </main>
  );
}
