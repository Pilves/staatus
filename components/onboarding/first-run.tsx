import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { CheckCircle } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';

/**
 * A success moment (DESIGN_RULES §2, Tier 2): one sentence that fades in by
 * opacity only, 200 ms, when it is first inserted. The reduced-motion reset in
 * globals.css collapses the transition, so there it is simply present.
 */
export function SuccessLine({ text, className = '' }: { text: string; className?: string }) {
  return (
    <p role="status" className={`flex gap-2 text-sm leading-6 text-zinc-700 transition-opacity duration-200 ease-out starting:opacity-0 dark:text-zinc-300 ${className}`}>
      <CheckCircle size={16} {...icon} className="native-success-pulse mt-1 shrink-0" />
      <span className="min-w-0 max-w-prose">{text}</span>
    </p>
  );
}

const linkClass = 'rounded-[var(--native-radius-small)] underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

/**
 * The employee's day-one Shifts screen: nothing is published yet, so the empty
 * state says what will appear and what makes it appear. Not a tip: it has no
 * "Hide tips" and ignores it. The Telegram line only when nothing but the web
 * inbox would tell them.
 */
export async function ShiftsEmptyFirstRun({ telegram }: { telegram: boolean }) {
  const t = await getTranslations('Onboarding');
  const portal = await getTranslations('EmployeePortal');
  return (
    <section aria-labelledby="shifts-empty">
      <h2 id="shifts-empty" className="text-lg font-medium tracking-tight">{t('shiftsEmptyTitle')}</h2>
      <p className="mt-2 max-w-prose text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('shiftsEmptyBody')}</p>
      {telegram && (
        <p className="mt-4 max-w-prose text-sm leading-6 text-zinc-700 dark:text-zinc-300">
          {t.rich('shiftsEmptyTelegram', {
            me: portal('navMe'),
            link: (chunks) => <Link href="/employee/preferences" className={linkClass}>{chunks}</Link>,
          })}
        </p>
      )}
    </section>
  );
}
