import { useTranslations } from 'next-intl';
import { FormBlock } from '@/components/skeletons/form-block';
import { Pulse } from '@/components/skeletons/pulse';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /admin/businesses/[businessId] — header with the back link, the business heading, its sections. */
export default function AdminBusinessLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')} className="mx-auto min-h-dvh max-w-4xl px-[max(1.5rem,env(safe-area-inset-left),env(safe-area-inset-right))] pt-[max(2rem,env(safe-area-inset-top))] pb-[max(3rem,env(safe-area-inset-bottom))] sm:px-8">
      <header className="mb-10 flex flex-wrap items-center justify-between gap-4">
        <TextLine className="h-6 w-20" />
        <div className="ml-auto flex items-center gap-4">
          <TextLine className="h-11 w-24" />
          <Pulse className="h-11 w-11 rounded-full" />
        </div>
      </header>
      <TextLine className="h-8 w-64" />
      <TextLine className="mt-3 h-4 w-48" />
      <TextLine className="mt-3 h-11 w-32" />
      {[0, 1].map((i) => (
        <section key={i} className="mt-10 border-t border-zinc-300 pt-8 dark:border-zinc-700">
          <TextLine className="h-5 w-40" />
          <div className="mt-6"><FormBlock /></div>
        </section>
      ))}
    </main>
  );
}
