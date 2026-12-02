import { readOverviewSettings } from '@/lib/owner/overview';
import { pageRequest } from '@/lib/auth/page-request';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { LoadError } from '@/components/kit/load-error';
import { SetupFlow, setupComplete } from '@/modules/scheduling/components/owner/setup-flow';
import { requirePageAccess } from '@/lib/auth/page-access';
import { listLocations } from '@/lib/people/locations';
import { pageRead } from '@/lib/http/page-read';
import { listRoles } from '@/lib/people/roles';
import { getOwnerSetup } from '@/modules/scheduling/server/setup';
import { readCalendarPrompt } from '@/modules/scheduling/server/calendar/prompt';
import { listRoleRates } from '@/modules/scheduling/server/payroll/pay-terms';

export async function generateMetadata() {
  const t = await getTranslations('OwnerSetup');
  return { title: t('pageTitle') };
}

export default async function OwnerPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  // Owner-only, like every page the steps below lead to: a location manager
  // configures nothing, and linking them here would promise a denial.
  if (!await requirePageAccess(['owner'])) return <AccessDenied ownerOnly />;
  const t = await getTranslations('OwnerSetup');
  const request = await pageRequest();
  // The checklist is the owner's home only until it is finished; after that
  // the home follows the owner's explicit Overview preference. Finished is the
  // usual visit, so it asks only those two, together; the
  // checklist's own reads follow only while a step is still open.
  const [[setupSettled], overview] = await Promise.all([
    Promise.allSettled([getOwnerSetup(request)]),
    readOverviewSettings(request).catch(() => null),
  ]);
  const setupRead = pageRead(setupSettled, { moduleId: 'scheduling' });
  if ('denied' in setupRead) return <AccessDenied />;
  const setup = 'ok' in setupRead ? setupRead.ok.setup : null;
  if (setup && setupComplete(setup)) {
    redirect(overview && 'overviewEnabled' in overview && overview.overviewEnabled ? '/manager' : '/owner/periods');
  }

  const settled = await Promise.allSettled([
    listLocations(request),
    listRoles(request),
    readCalendarPrompt(request),
    listRoleRates(request),
  ]);
  const locationRead = pageRead(settled[0]);
  const roleRead = pageRead(settled[1]);
  if ([locationRead, roleRead].some((read) => 'denied' in read)) return <AccessDenied />;

  const locations = 'ok' in locationRead ? locationRead.ok.locations : null;
  const roles = 'ok' in roleRead ? roleRead.ok.roles : null;

  // One failed read, one retry block: a half-rendered checklist would report
  // steps as incomplete that are not.
  if (!setup || !locations || !roles) {
    return (
      <main>
        <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
        <LoadError message={t('loadError')} reload={t('reload')} path="/owner" />
      </main>
    );
  }

  // Optional step: a failed read drops it rather than failing the checklist.
  const calendar = settled[2].status === 'fulfilled' && 'prompt' in settled[2].value ? settled[2].value.prompt?.status ?? null : null;
  const calendarResult = (await searchParams ?? {}).calendar;
  // The role step's rate applies from today on the tenant's calendar, as on Roles; a failed read leaves the server's default.
  const today = settled[3].status === 'fulfilled' && 'today' in settled[3].value ? settled[3].value.today : undefined;

  return (
    <main>
      <SetupFlow setup={setup} locations={locations} today={today} calendar={calendar} calendarResult={typeof calendarResult === 'string' ? calendarResult : undefined} />
    </main>
  );
}
