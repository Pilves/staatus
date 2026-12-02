import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RegisterServiceWorker } from '@/components/pwa/service-worker';
import { getRequestTenantContext, getTenantBusiness, isPlatformHost } from '@/lib/tenant/context';
import {
  ADMIN_ACCENT_PALETTE,
  NEUTRAL_ACCENT_PALETTE,
  accentCssVariables,
  deriveAccent,
} from '@/lib/theme/accent';

// An unknown or apex host 404s in the layout below, and Next titles that
// response twice: the 404 document from the layouts and `not-found.tsx`, the
// payload the browser hydrates from the layouts and the intended page. A throw
// here leaves both without a title, so this returns one instead, as a template
// with no `%s`, which replaces whatever title the page resolves.
export async function generateMetadata(): Promise<Metadata> {
  if (await isPlatformHost()) return {};
  const title = `${(await getTranslations('M18Shared'))('notFoundTitle')} | Staatus`;
  return { title: { default: title, template: title } };
}

export default async function PlatformLayout({ children }: { children: ReactNode }) {
  const context = await getRequestTenantContext();

  // Admin hosts have no per-tenant accent; they get their own ink palette.
  // Malformed stored values fall back silently to the neutral palette so a bad
  // hex cannot crash the layout. Server-side save validation prevents new bad
  // values from being stored (see /api/admin/businesses/[businessId]/accent).
  let palette = context.kind === 'admin' ? ADMIN_ACCENT_PALETTE : NEUTRAL_ACCENT_PALETTE;
  if (context.kind === 'tenant') {
    const tenant = await getTenantBusiness(context.businessId);
    if (tenant?.accentColor) {
      const derived = deriveAccent(tenant.accentColor);
      if (derived.ok) palette = derived.palette;
    }
  }

  return (
    <>
      {/* Per-request RSC scope: no global mutation, no cross-tenant leak. */}
      <style>{accentCssVariables(palette)}</style>
      {/* The installable app is a tenant's; admin has no offline view. */}
      {context.kind === 'tenant' && <RegisterServiceWorker />}
      {children}
    </>
  );
}
