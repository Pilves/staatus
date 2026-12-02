import { useTranslations } from 'next-intl';
import { ListRow } from '@/components/skeletons/list-row';
import { Pulse } from '@/components/skeletons/pulse';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /admin — its own header, heading, account requests, then the business list. */
export default function AdminLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')} className="mx-auto min-h-dvh max-w-4xl px-[max(1.5rem,env(safe-area-inset-left),env(safe-area-inset-right))] pt-[max(2rem,env(safe-area-inset-top))] pb-[max(3rem,env(safe-area-inset-bottom))] sm:px-8">
      <header className="mb-10 flex items-center justify-between gap-4">
        <TextLine className="h-6 w-20" />
        <Pulse className="h-11 w-11 rounded-full" />
      </header>
      <TextLine className="h-8 w-48" />
      <section className="mt-8">
        <TextLine className="h-5 w-40" />
        <div className="mt-2 flex flex-wrap gap-x-5">
          {[0, 1, 2, 3].map((i) => <TextLine key={i} className="h-11 w-16" />)}
        </div>
        <ul className="mt-4 divide-y divide-zinc-300 border-y border-zinc-300 dark:divide-zinc-700 dark:border-zinc-700">
          <ListRow />
          <ListRow />
        </ul>
      </section>
      <section className="mt-10 border-t border-zinc-300 pt-8 dark:border-zinc-700">
        <TextLine className="h-5 w-32" />
        <ul className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
          <ListRow />
          <ListRow />
          <ListRow />
        </ul>
      </section>
    </main>
  );
}
