'use client';

import { localePath } from '@/lib/site';

/**
 * Links to the same public page in the other language; the path decides a
 * public page's language. The click also stores the choice in the locale
 * cookie, so the workspace and sign-in pages that follow match it.
 */
export function LocaleSwitch({
  current,
  path,
  label,
  compact = false,
}: {
  current: 'en' | 'et';
  /** The page's path without a language prefix, e.g. `/privacy`. */
  path: string;
  label: string;
  // Header placements are tight on space; show the target locale's code
  // instead of its full name and carry the description on aria-label.
  compact?: boolean;
}) {
  const next = current === 'et' ? 'en' : 'et';
  return (
    <a
      href={localePath(path, next)}
      hrefLang={next}
      lang={next}
      aria-label={compact ? `${label}: ${next.toUpperCase()}` : undefined}
      onClick={() => { document.cookie = `locale=${next}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`; }}
      className="inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-md text-sm text-zinc-700 underline decoration-accent underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent active:translate-y-px dark:text-zinc-300"
    >
      {compact ? next.toUpperCase() : label}
    </a>
  );
}
