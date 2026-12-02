import { TextLine } from '@/components/skeletons/text-line';
import { useTranslations } from 'next-intl';

/** Skeleton for /owner/employees/[employeeId] — name, then Details, Availability and Access. */
export default function OwnerEmployeeLoading() {
  const t = useTranslations('Shell');
  return (
    <main aria-busy aria-label={t('loading')}>
      <TextLine className="h-8 w-56" />
      {[0, 1, 2].map((section) => (
        <section key={section} className="mt-8 border-t border-zinc-300 pt-6 dark:border-zinc-700">
          <TextLine className="h-5 w-36" />
          <TextLine className="mt-4 h-4 w-80" />
          <TextLine className="mt-2 h-4 w-64" />
        </section>
      ))}
    </main>
  );
}
