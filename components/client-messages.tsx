import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import { clientNamespaces, type ClientArea } from '@/lib/i18n/client-namespaces';

/**
 * The copy the browser gets for the client components under one layout.
 *Server components read theirs on the server, so a page no longer
 * carries the whole catalogue in its payload, and `router.refresh` no longer
 * downloads it again. Wrap everything the layout returns: a nested provider
 * replaces its parent's messages rather than adding to them.
 */
export async function ClientMessages({ area, children }: { area: ClientArea; children: ReactNode }) {
  const messages = await getMessages();
  const namespaces: readonly string[] = clientNamespaces[area];
  return (
    <NextIntlClientProvider messages={Object.fromEntries(namespaces.map((namespace) => [namespace, messages[namespace]]))}>
      {children}
    </NextIntlClientProvider>
  );
}
