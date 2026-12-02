import { pageRequest } from '@/lib/auth/page-request';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { LocaleSwitcher } from '@/components/locale-switcher';
import { KioskFlow } from '@/modules/attendance/components/kiosk/kiosk-flow';
import { getKioskScreen } from '@/modules/attendance/server/kiosk';

export async function generateMetadata() {
  const t = await getTranslations('Kiosk');
  return { title: t('pageTitle') };
}

const messageClass = 'text-2xl font-medium leading-9 text-balance';

/**
 * The tablet at the door (attendance §3b.6). No shell, no nav, no session:
 * the device cookie is the whole authority, and the page only decides which
 * of four screens the device gets — not a kiosk, disconnected, module off, or
 * the flow. Every time shown is formatted in the tenant's zone.
 */
export default async function KioskPage() {
  const t = await getTranslations('Kiosk');
  const screen = await getKioskScreen(await pageRequest());
  if ('error' in screen && screen.error === 'not_found') notFound();

  // A revoked device shows the one sentence and nothing else: no names, no
  // language switch, nothing to tap.
  if ('error' in screen && screen.error === 'revoked') {
    return (
      <main className="flex min-h-dvh items-center justify-center px-6">
        <p role="status" className={messageClass}>{t('disconnected')}</p>
      </main>
    );
  }

  return (
    <main className="min-h-dvh px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-8">
      <header className="mb-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <h1 className="text-xl font-medium [overflow-wrap:anywhere]">
          {'error' in screen ? t('title') : `${t('title')} · ${screen.locationName}`}
        </h1>
        <LocaleSwitcher />
      </header>
      {'error' in screen
        ? <>
          <p role="status" className={messageClass}>{t(screen.error === 'unauthorized' ? 'notAKiosk' : screen.error === 'subscription_required' ? 'subscriptionRequired' : 'moduleOff')}</p>
          {/* Whoever opened /kiosk on their own phone needs a way back to the app. */}
          {screen.error === 'unauthorized' && <a href="/login" className="mt-6 inline-flex min-h-11 touch-manipulation items-center rounded-md text-base underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{t('signIn')}</a>}
        </>
        : screen.employees.length === 0
          ? <p className={messageClass}>{t('noPeople')}</p>
          : <KioskFlow employees={screen.employees} locationName={screen.locationName} timeZone={screen.timeZone} />}
    </main>
  );
}
