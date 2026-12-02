'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { secondaryButtonClass } from '@/components/kit/form-styles';

const linkClass = 'inline-flex min-h-11 items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

/** A page or nested layout that threw: the same shell as the 404, with a retry instead of a dead end. */
export default function PlatformError({ reset }: { error: Error; reset: () => void }) {
  const t = useTranslations('M18Shared');
  return (
    <main className="mx-auto max-w-2xl px-6 py-16 sm:px-8">
      <h1 className="text-3xl font-medium">{t('errorTitle')}</h1>
      <p className="mt-4 max-w-prose text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('errorBody')}</p>
      <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
        <button type="button" onClick={reset} className={secondaryButtonClass}>{t('tryAgain')}</button>
        <Link href="/" className={linkClass}>{t('backHome')}</Link>
      </div>
    </main>
  );
}
