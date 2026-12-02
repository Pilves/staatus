import { cookies, headers } from 'next/headers';
import { pageRequest } from '@/lib/auth/page-request';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { LoadError } from '@/components/kit/load-error';
import { WelcomeChannels } from '@/components/onboarding/welcome-channels';
import { requirePageAccess } from '@/lib/auth/page-access';
import { pushConfig } from '@/lib/notifications/push-config';
import type { WelcomeChannel } from '@/lib/notifications/preferences';
import { readNotificationSettings, saveWelcomeChannel } from '@/lib/notifications/settings';

export async function generateMetadata() {
  const t = await getTranslations('EmployeeWelcome');
  return { title: t('pageTitle') };
}

/**
 * First run: one screen, one choice of channel. The employee pages
 * send every new employee here until a matrix is stored; this page itself
 * never redirects, so it cannot loop, and it still renders for someone who
 * opens it later by hand.
 */
export default async function EmployeeWelcomePage() {
  const identity = await requirePageAccess();
  if (!identity || identity.access.kind !== 'tenant') return <AccessDenied />;
  const t = await getTranslations('EmployeeWelcome');
  const read = await readNotificationSettings(await pageRequest()).catch(() => null);

  async function choose(channel: WelcomeChannel | null) {
    'use server';
    const result = await saveWelcomeChannel({ headers: await headers(), cookies: await cookies() }, channel);
    if ('error' in result) throw new Error(result.error);
    // No redirect here: Next renders a redirect target by an internal fetch whose
    // Host is the container's, not the tenant's, so /employee came back as Not found
    // (as in team-calendar.tsx). The welcome screen navigates once the choice is saved.
    // The nav may have cached the portal's pages redirecting here.
    revalidatePath('/employee', 'layout');
  }

  const mutedClass = 'max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400';
  return (
    <main>
      <header className="mb-8">
        <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
        <p className={`mt-2 ${mutedClass}`}>{t('description')}</p>
      </header>
      {read && 'settings' in read ? (
        <WelcomeChannels email={read.settings.email} pushPublicKey={pushConfig()?.publicKey} telegramLinked={read.settings.telegramLinked} choose={choose} />
      ) : <LoadError message={t('loadError')} reload={t('reload')} path="/employee/welcome" />}
    </main>
  );
}
