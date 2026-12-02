import { useTranslations } from 'next-intl';
import { Pulse } from '@/components/skeletons/pulse';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /kiosk — the door tablet's heading and language switch, then the people to pick from. */
export default function KioskLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')} className="min-h-dvh px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-8">
      <header className="mb-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <TextLine className="h-6 w-56" />
        <TextLine className="h-11 w-24" />
      </header>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => <Pulse key={i} className="h-16 w-full rounded-lg" />)}
      </div>
    </main>
  );
}
