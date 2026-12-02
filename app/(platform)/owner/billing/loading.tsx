import { useTranslations } from 'next-intl';
import { Pulse } from '@/components/skeletons/pulse';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /owner/billing — the Settings heading and nav beside the section heading and the two module cards. */
export default function OwnerBillingLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <TextLine className="h-8 w-40" />
      <TextLine className="mt-3 h-4 w-80" />
      <div className="mt-8 md:grid md:grid-cols-[11rem_minmax(0,1fr)] md:gap-10">
        <div className="mb-6 md:mb-0">
          <TextLine className="h-11 w-full md:hidden" />
          <div className="hidden space-y-1 md:block">
            {[0, 1, 2, 3, 4].map((i) => <TextLine key={i} className="h-11 w-full" />)}
          </div>
        </div>
        <section className="min-w-0">
          <TextLine className="h-6 w-48" />
          <TextLine className="mt-2 h-4 w-72" />
          <div className="mt-6 grid gap-5 lg:grid-cols-2">
            {[0, 1].map((i) => (
              <div key={i} className="space-y-5 rounded-lg border border-zinc-300 p-5 sm:p-6 dark:border-zinc-700">
                <div className="flex items-baseline justify-between gap-6">
                  <TextLine className="h-6 w-32" />
                  <TextLine className="h-3 w-16" />
                </div>
                <TextLine className="h-4 w-full max-w-xs" />
                <Pulse className="h-11 w-36" />
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
