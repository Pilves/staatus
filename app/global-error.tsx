'use client';

import Link from 'next/link';
import './globals.css';

import { useEffect, useState, useSyncExternalStore } from 'react';

// The root provider is gone, so read the shared copy directly. Use the server
// snapshot during hydration before resolving the browser's locale cookie.
const subscribe = () => () => {};
const localeSnapshot = () => /(?:^|; )locale=et(?:;|$)/.test(document.cookie) ? 'et' : 'en';
const serverLocaleSnapshot = () => 'en';

export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  const locale = useSyncExternalStore(subscribe, localeSnapshot, serverLocaleSnapshot);
  // Loaded only once this shows: a static import put both whole
  // catalogues in a chunk that every page downloads and parses.
  const [t, setT] = useState<Record<'errorTitle' | 'errorBody' | 'tryAgain' | 'backHome', string> | null>(null);
  useEffect(() => {
    let live = true;
    (locale === 'et' ? import('@/messages/et.json') : import('@/messages/en.json'))
      .then((messages) => { if (live) setT(messages.default.M18Shared); }, () => {});
    return () => { live = false; };
  }, [locale]);
  return (
    <html lang={locale} className="scheme-light dark:scheme-dark">
      <body className="min-h-dvh bg-zinc-50 font-sans text-zinc-950 antialiased dark:bg-zinc-950 dark:text-zinc-50">
        {t && (
          <main className="mx-auto max-w-2xl px-6 py-16 sm:px-8">
            <h1 className="text-3xl font-medium">{t.errorTitle}</h1>
            <p className="mt-4 max-w-prose text-base leading-7 text-zinc-600 dark:text-zinc-400">{t.errorBody}</p>
            <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
              <button type="button" onClick={reset} className="min-h-12 rounded-md border border-zinc-500 px-4 py-2 text-sm font-medium">{t.tryAgain}</button>
              <Link href="/" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">{t.backHome}</Link>
            </div>
          </main>
        )}
      </body>
    </html>
  );
}
