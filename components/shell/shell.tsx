import type { CSSProperties, ReactNode } from 'react';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { AssistantTrigger } from '@/components/assistant/trigger';
import { BrandMark } from '@/components/brand-mark';
import { setLocale } from '@/components/locale-switcher';
import { sessionCookieName } from '@/lib/auth/http';
import { validateSession } from '@/lib/auth/session';
import { listWorkplaces } from '@/lib/auth/workplaces';
import { getRequestTenantContext } from '@/lib/tenant/context';
import { AccountMenu, type WorkplaceItem } from './account-menu';

// The content width inside the page area (`--frame`, app/globals.css): the
// owner and manager pages use the header's full 90rem.
const widths = { narrow: '42rem', default: '56rem', wide: '72rem', full: '90rem' } as const;

/** The signed-in address and the workplaces available to this person. */
async function readAccount(): Promise<{ email?: string; workplaces: WorkplaceItem[] }> {
  let email: string | undefined;
  try {
    const host = await getRequestTenantContext();
    const token = (await cookies()).get(sessionCookieName())?.value;
    const user = host.kind === 'tenant' && token ? await validateSession(token) : null;
    if (!user || host.kind !== 'tenant') return { workplaces: [] };
    email = user.email;
    const list = await listWorkplaces(user.id);
    return { email, workplaces: list.map(({ businessId, name }) => ({ businessId, name, current: businessId === host.businessId })) };
  } catch {
    // A failed read only drops the switcher; the page itself still renders.
    return { email, workplaces: [] };
  }
}

/**
 * The one page frame for everyone signed in to a tenant: brand, the role's nav, then the bell (employees), the theme toggle and the
 * account menu.
 * Workspace and view switching have their own menu beside the account controls.
 *
 * With `bottomBar` the nav moves to a fixed bar below 640 px, so the content
 * keeps room for it underneath.
 *
 * The frame is the viewport (`[data-shell]` in app/globals.css): the header
 * stays and `#main` is the page's one scroller.
 */
export async function Shell({
  nav,
  bell,
  bottomBar = false,
  ownerMobile = false,
  width = 'default',
  compact = false,
  settingsHref,
  scheduleHref,
  employeeHref,
  homeHref = '/',
  showHomeLabel = false,
  children,
}: {
  nav: ReactNode;
  settingsHref?: string;
  scheduleHref?: string;
  employeeHref?: string;
  homeHref?: string;
  showHomeLabel?: boolean;
  bell?: ReactNode;
  bottomBar?: boolean;
  ownerMobile?: boolean;
  width?: keyof typeof widths;
  /** Compact desktop frame for the manager coverage overview only. */
  compact?: boolean;
  children: ReactNode;
}) {
  const mobileChrome = ownerMobile || bottomBar;
  const { email, workplaces } = await readAccount();
  const t = await getTranslations('Shell');
  return (
    // `min-h-dvh` stays: builder-roster.module.css finds the frame by it.
    <div data-shell data-bottom-bar={bottomBar || undefined} data-owner-mobile={ownerMobile || undefined} data-overview-frame={compact || undefined} className="min-h-dvh" style={{ '--frame': widths[width] } as CSSProperties}>
      {/* The first tab stop: past the header's controls straight to the page. */}
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-zinc-50 focus:px-4 focus:text-sm focus:font-medium focus:text-zinc-950 focus:outline-2 focus:outline-offset-2 focus:outline-accent dark:focus:bg-zinc-950 dark:focus:text-zinc-50">
        {t('skipToContent')}
      </a>
      {/* As wide as the widest page frame (the schedule and the People tabs),
          so the nav stays put from one page to the next. */}
      <header className="mx-auto flex max-w-[90rem] flex-wrap items-center gap-x-6">
        <Link href={homeHref} className="inline-flex min-h-11 touch-manipulation items-center gap-2 rounded-sm text-lg font-semibold outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent"><BrandMark />{showHomeLabel && <span className="sr-only text-sm font-medium lg:not-sr-only">{t('home')}</span>}</Link>
        {/* Last in the row below 640 px, so the nav gets a line of its own
            instead of wrapping between the brand and the menu. */}
        <div className="order-last w-full sm:order-none sm:w-auto sm:flex-1">{nav}</div>
        <div className="ml-auto flex items-center gap-3">
          <AssistantTrigger mobileQuick={mobileChrome} />
          {bell}
          <AccountMenu mobile={mobileChrome} setLocale={setLocale} workplaces={workplaces} settingsHref={settingsHref} scheduleHref={scheduleHref} employeeHref={employeeHref} email={email} />
        </div>
      </header>
      <div id="main" tabIndex={-1} data-requests-stage={ownerMobile ? '' : undefined} data-overview-content={compact || undefined} className="outline-none">{children}</div>
    </div>
  );
}
