import { useTranslations } from 'next-intl';
import { FormBlock } from '@/components/skeletons/form-block';
import { TextLine } from '@/components/skeletons/text-line';

/** Skeleton for /employee/preferences — heading, the sections nav beside one section's form. */
export default function EmployeePreferencesLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <TextLine className="h-8 w-40" />
      <TextLine className="mt-3 h-4 w-72" />
      <div className="mt-8 md:grid md:grid-cols-[11rem_minmax(0,1fr)] md:gap-10">
        <div className="mb-6 md:mb-0">
          <TextLine className="h-11 w-full md:hidden" />
          <div className="hidden space-y-1 md:block">
            {[0, 1, 2, 3].map((i) => <TextLine key={i} className="h-11 w-full" />)}
          </div>
        </div>
        <section className="min-w-0">
          <TextLine className="h-6 w-40" />
          <TextLine className="mt-2 h-4 w-72" />
          <div className="mt-6"><FormBlock /></div>
        </section>
      </div>
    </main>
  );
}
