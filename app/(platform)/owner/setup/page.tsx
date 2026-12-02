import { dayFormat } from '@/lib/i18n/dates';
import { ThemeSwitcher } from '@/components/theme-switcher';
import { MonthDialSetting } from '@/components/settings/month-dial-setting';
import { OverviewSetting } from '@/components/settings/overview-setting';
import { readOverviewSettings } from '@/lib/owner/overview';
import { SettingsNav } from '@/components/settings/settings-nav';
import { SettingsSection } from '@/components/settings/settings-section';
import { settingsNavGroups } from '@/components/settings/nav-groups';
import { HelpPopover } from '@/components/settings/help-popover';
import { Block, Row, linkClass, mutedClass } from '@/components/settings/section';
import { RowMenu } from '@/components/settings/row-menu';
import { getOwnerSetup } from '@/modules/scheduling/server/setup';
import { SetupContinue } from '@/modules/scheduling/components/owner/setup-continue';
import { CalendarConnection } from '@/modules/scheduling/components/owner/calendar-connection';
import { connectionSummary } from '@/modules/scheduling/server/calendar/connection';
import { calendarOAuthConfig } from '@/lib/calendar/oauth';
import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { Plus, UsersThree } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { secondaryButtonClass } from '@/components/kit/form-styles';
import { redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { Panel } from '@/components/kit/panel';
import { AccentPicker } from '@/components/settings/accent-picker';
import { ApiTokensSection } from '@/components/settings/api-tokens';
import { AgentConnect } from '@/components/settings/agent-connect';
import { LoadError } from '@/components/kit/load-error';
import { LocationForm } from '@/components/people/location-form';
import { LogoForm } from '@/components/settings/logo-form';
import { RegionForm } from '@/components/admin/region-form';
import { ChoiceForm } from '@/components/settings/choice-form';
import { CALENDAR_DISPLAYS } from '@/lib/owner/calendar-display';
import { HOURS_BASES } from '@/lib/people/hours-basis';
import { supportEmail } from '@/lib/site';
import { db } from '@/db/client';
import { business as businessTable } from '@/db/schema';
import { requirePageAccess } from '@/lib/auth/page-access';
import { listEmployees } from '@/lib/people/employees';
import { calendarServiceAccount, listLocations } from '@/lib/people/locations';
import { listApiTokens } from '@/lib/auth/api-token';
import { ownerAccess } from '@/lib/auth/owner-access';
import { jurisdictions } from '@/lib/admin/region';
import { getOwnerBreakRule, getOwnerPaidHoursSource, getOwnerCalendarDisplay, getOwnerHoursBasis, getOwnerRegion } from '@/lib/owner/settings';
import { BreakRuleForm } from '@/components/settings/break-rule-form';
import { pageRead } from '@/lib/http/page-read';
import { getFormatter } from 'next-intl/server';
import { KioskDevices } from '@/modules/attendance/components/kiosk/kiosk-devices';
import { listKioskDevices } from '@/modules/attendance/server/kiosk';

export async function generateMetadata() {
  const t = await getTranslations('Settings');
  return { title: t('pageTitle') };
}

/**
 * Settings sections keep their own URL while preserving existing panel links.
 * Setup progress uses the same database counts as the guided owner onboarding.
 */
export default async function OwnerSetupPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  if (!await requirePageAccess(['owner'])) return <AccessDenied ownerOnly />;
  const t = await getTranslations('OwnerSetup');
  const settings = await getTranslations('Settings');
  const regionText = await getTranslations('OwnerRegion');
  const displayText = await getTranslations('OwnerCalendarDisplay');
  const sourceDate = dayFormat(await getLocale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const sourceText = await getTranslations('OwnerPaidHoursSource');
  const basisText = await getTranslations('OwnerHoursBasis');
  const breakText = await getTranslations('OwnerBreakRule');
  const tipsText = await getTranslations('OwnerTips');
  const shell = await getTranslations('Shell');
  const request = await pageRequest();
  const access = await ownerAccess(request);
  if ('error' in access) return <AccessDenied />;
  const params = await searchParams ?? {};
  // Data requests moved to People, as did roles and certifications; their old links still open the same panel there.
  if (params.section === 'data') redirect('/owner/employees/data-requests');
  if (params.role || params.certification || params.add === 'role' || params.add === 'certification' || params.section === 'roles' || params.section === 'certifications') {
    const moved = new URLSearchParams();
    for (const key of ['role', 'certification', 'add'] as const) if (typeof params[key] === 'string') moved.set(key, params[key]);
    redirect(`/owner/employees/roles${moved.size ? `?${moved}` : ''}`);
  }
  const settled = await Promise.allSettled([
    listLocations(request), listEmployees(request),
    // `business` has no RLS (tenant root, §2.1); `ownerAccess` above fixed the id to the caller's own.
    db.select({ name: businessTable.name, subdomain: businessTable.subdomain, accentColor: businessTable.accentColor, logoUrl: businessTable.logoUrl })
      .from(businessTable).where(eq(businessTable.id, access.businessId)).limit(1),
    getOwnerSetup(request),
    getOwnerRegion(request),
    listKioskDevices(request),
    getOwnerCalendarDisplay(request),
    getOwnerHoursBasis(request),
    readOverviewSettings(request),
    getOwnerPaidHoursSource(request),
    getOwnerBreakRule(request),
  ]);
  const breakRule = settled[10].status === 'fulfilled' && 'breakRule' in settled[10].value ? settled[10].value.breakRule : null;
  const paidSources = settled[9].status === 'fulfilled' && 'locations' in settled[9].value ? settled[9].value.locations : null;
  const paidSource = paidSources?.[0]?.pending?.source ?? paidSources?.[0]?.source ?? 'schedule';
  const overview = settled[8].status === 'fulfilled' && 'overviewEnabled' in settled[8].value ? settled[8].value.overviewEnabled : null;
  const hoursBasis = settled[7].status === 'fulfilled' && 'hoursBasis' in settled[7].value ? settled[7].value.hoursBasis : null;
  // Offered only while there is exactly one location: with several the place and hours matter.
  const display = settled[6].status === 'fulfilled' && 'calendarDisplay' in settled[6].value && settled[6].value.locations === 1 ? settled[6].value.calendarDisplay : null;
  const [locationRead, employeeRead] = [pageRead(settled[0]), pageRead(settled[1])];
  if ([locationRead, employeeRead].some((read) => 'denied' in read)) return <AccessDenied />;
  const setupRead = pageRead(settled[3], { optionalModule: true });
  if ('denied' in setupRead) return <AccessDenied />;
  const setup = 'ok' in setupRead ? setupRead.ok.setup : null;
  const [business] = settled[2].status === 'fulfilled' ? settled[2].value : [];
  const region = settled[4].status === 'fulfilled' && 'region' in settled[4].value ? settled[4].value : null;
  const locations = 'ok' in locationRead ? locationRead.ok.locations : null;
  const employees = 'ok' in employeeRead ? employeeRead.ok.employees : null;
  // Staffing targets are Scheduling's: without the module the location rows leave the link out.
  const scheduling = !('unavailable' in setupRead);

  const people = (count: number | undefined) => (count === undefined ? '' : t('peopleCount', { count }));
  const holding = (id: string) => employees?.filter((employee) => employee.locationIds.includes(id)).length;
  const pending = employees?.filter((employee) => employee.invitation.status === 'pending').length ?? 0;
  const calendarEmail = calendarServiceAccount();
  // Kiosk devices live in the location panel (§3b.6); a refused or failed read
  // just leaves the block out, since the module may simply be off here.
  const kioskRead = settled[5].status === 'fulfilled' ? settled[5].value : null;
  const format = await getFormatter();
  const relative = (iso: string) => format.relativeTime(new Date(iso), new Date());
  const kioskDevices = (locationId: string) => (kioskRead && 'devices' in kioskRead ? kioskRead.devices : null)
    ?.filter((device) => device.locationId === locationId)
    .map((device) => ({ id: device.id, name: device.name, added: relative(device.createdAt), lastSeen: device.lastSeenAt && relative(device.lastSeenAt) }));
  const calendarResult = params.calendar;
  const sections = ['business', 'brand', 'locations', 'schedule', 'pay', 'integrations', 'display'];
  // The flat list of 2026-10-27 renamed three sections; old links, bookmarks and the OAuth return keep landing.
  const renamed: Record<string, string> = { appearance: 'display', calendar: 'integrations', api: 'integrations' };
  if (typeof params.section === 'string' && renamed[params.section]) {
    const moved = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (Array.isArray(value)) value.forEach((part) => moved.append(key, part));
      else if (value !== undefined) moved.set(key, value);
    }
    moved.set('section', renamed[params.section]);
    redirect(`/owner/setup?${moved}`);
  }
  // Direct links to an editor and OAuth results must reveal the matching section.
  const inferred = params.calendar ? 'integrations' : params.location || params.add === 'location' ? 'locations'
    : params.add === 'token' ? 'integrations'
    : params.business ? 'brand' : params.region ? 'business' : params.display ? 'schedule'
    : params['paid-hours'] || params.hours || params.breaks ? 'pay' : undefined;
  const requested = inferred ?? params.section;
  // An unknown section is not silently Business: the URL says which section is open.
  if (typeof requested === 'string' && !sections.includes(requested)) redirect('/owner/setup');
  const section = typeof requested === 'string' ? requested : 'business';
  // The location form's calendar helper says manage, not connect, once a Google connection row exists.
  const calendarConnected = calendarOAuthConfig() !== null
    && (await connectionSummary(access.businessId).catch(() => null))?.connection != null;
  if (inferred && !params.calendar && params.section !== section) {
    const normalized = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (Array.isArray(value)) value.forEach((part) => normalized.append(key, part));
      else if (value !== undefined) normalized.set(key, value);
    }
    normalized.set('section', section);
    redirect(`/owner/setup?${normalized}`);
  }
  const sectionHelp = (key: string) => ({ label: settings('helpLabel', { topic: settings(`${key}.title`) }), text: settings(`${key}.help`) });
  // Read only for its own section: the list is the tenant's credentials, not something every settings visit needs.
  const tokens = section === 'integrations' ? await listApiTokens(access.businessId).catch(() => null) : null;

  return (
    <main>
      <header className="mb-8">
        <h1 className="text-3xl font-medium text-balance">{settings('title')}</h1>
      </header>
      {setup && <SetupContinue setup={setup} className="mb-8" />}
      {'failed' in setupRead && <LoadError message={settings('progressFailed')} reload={t('reload')} path={`/owner/setup?section=${section}`} />}
      {/* Settings is forms and prose: a comfortable measure inside the wide frame. */}
      <div className="md:grid md:grid-cols-[13rem_minmax(0,48rem)] md:gap-10">
        {/* Every section but Integrations is on the page, so the nav swaps them in the browser;
            Integrations reads the tenant's API tokens, which only its own visit needs. */}
        <SettingsNav label={settings('sectionLabel')} loading={shell('loading')} current={section} groups={await settingsNavGroups()} local={sections.filter((value) => value !== 'integrations')} hideLabel />
        <div className="min-w-0">
      {/* `appearance` is the id ThemeSwitcher's form is labelled by. */}
      <SettingsSection value="display" initial={section}><Block id="appearance" title={settings('display.title')} description={settings('display.description')}><ThemeSwitcher /></Block></SettingsSection>
      <SettingsSection value="business" initial={section}><Block id="setup-business" description={settings('business.description')} title={settings('business.title')}>
        {/* Every value here is a row whose Edit opens a panel, the same way locations are changed. */}
        <ul>
          {business && <Row name={settings('business.name')} facts={`${business.name} · ${business.subdomain}`} />}
          {!region ? <li><LoadError message={regionText('loadError')} reload={t('reload')} path="/owner/setup?section=business" /></li> : (
            <Row name={regionText('title')} facts={[regionText('jurisdictionName', { code: region.region.jurisdiction }), region.region.timeZone, region.timeZoneLocked && regionText('lockedShort')].filter(Boolean).join(' · ')}>
              <Link href="?section=business&region=1" className={linkClass}>{t('edit')}</Link>
              <Panel title={regionText('title')} param="region">
                <p className={`mb-6 ${mutedClass}`}>{regionText('description')}</p>
                <RegionForm key={`region-${access.businessId}`} endpoint="/api/owner/settings/region" namespace="OwnerRegion"
                  initialJurisdiction={region.region.jurisdiction} initialTimeZone={region.region.timeZone}
                  jurisdictions={jurisdictions()} timeZones={Intl.supportedValuesOf('timeZone')} timeZoneLocked={region.timeZoneLocked} supportEmail={supportEmail()} />
              </Panel>
            </Row>
          )}
        </ul>
      </Block></SettingsSection>

      <SettingsSection value="brand" initial={section}><Block id="setup-brand" description={settings('brand.description')} title={settings('brand.title')}>
        {!business ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/setup?section=brand" /> : (
          <div className="mt-2 space-y-8">
            <AccentPicker key={access.businessId} initialAccent={business.accentColor} />
            <LogoForm key={`logo-${access.businessId}`} endpoint="/api/owner/settings/logo" namespace="OwnerSettings" initialLogoUrl={business.logoUrl} />
          </div>
        )}
      </Block></SettingsSection>

      <SettingsSection value="schedule" initial={section}><Block id="setup-schedule" description={settings('schedule.description')} title={settings('schedule.title')}>
        <ul>
          {display && (
            <Row name={displayText('title')} facts={displayText(`${display}.label`)}>
              <Link href="?section=schedule&display=1" className={linkClass}>{t('edit')}</Link>
              <Panel title={displayText('title')} param="display">
                <p className={`mb-6 ${mutedClass}`}>{displayText('description')}</p>
                <ChoiceForm key={`display-${access.businessId}`} endpoint="/api/owner/settings/calendar-display" namespace="OwnerCalendarDisplay" field="calendarDisplay" choices={CALENDAR_DISPLAYS} initial={display} />
              </Panel>
            </Row>
          )}
          {scheduling && <li><MonthDialSetting /></li>}
          {scheduling && (overview === null ? <li><LoadError message={t('loadError')} reload={t('reload')} path="/owner/setup?section=schedule" /></li> : <li><OverviewSetting key={`overview-${access.businessId}`} initial={overview} /></li>)}
        </ul>
        {!display && !scheduling && <p className={mutedClass}>{settings('schedule.empty')}</p>}
      </Block></SettingsSection>

      <SettingsSection value="pay" initial={section}><Block id="setup-pay" description={settings('pay.description')} title={settings('pay.title')}>
        <ul>
          {paidSources && paidSources.length > 0 && (
            <Row name={sourceText('title')} facts={paidSources.map((place) => `${place.name}: ${sourceText(`${place.source}.label`)}`).join(' · ')}>
              <Link href="?section=pay&paid-hours=1" className={linkClass}>{t('edit')}</Link>
              <Panel title={sourceText('title')} param="paid-hours">
                <p className={`mb-6 ${mutedClass}`}>{sourceText('description')}</p>
                <ul className="mb-6 space-y-3">
                  {paidSources.map((place) => <li key={place.locationId}>
                    <p>{place.name}: {sourceText(`${place.source}.label`)}</p>
                    {place.pending && <p className={mutedClass}>{sourceText('pending', { source: sourceText(`${place.pending.source}.label`), date: sourceDate.format(new Date(`${place.pending.effectiveFrom}T00:00:00Z`)) })}</p>}
                  </li>)}
                </ul>
                <ChoiceForm endpoint="/api/owner/settings/paid-hours-source" namespace="OwnerPaidHoursSource" field="paidHoursSource" choices={['schedule', 'clock-ins']} initial={paidSource} />
              </Panel>
            </Row>
          )}
          {hoursBasis && (
            <Row name={basisText('title')} facts={basisText(`${hoursBasis}.label`)}>
              <Link href="?section=pay&hours=1" className={linkClass}>{t('edit')}</Link>
              <Panel title={basisText('title')} param="hours">
                <p className={`mb-6 ${mutedClass}`}>{basisText('description')}</p>
                <ChoiceForm key={`hours-${access.businessId}`} endpoint="/api/owner/settings/hours-basis" namespace="OwnerHoursBasis" field="hoursBasis" choices={HOURS_BASES} initial={hoursBasis} />
              </Panel>
            </Row>
          )}
          {scheduling && breakRule && (
            <Row name={breakText('title')} facts={breakRule.minutes === 0 ? breakText('none') : breakText('summary', { minutes: breakRule.minutes, hours: breakRule.afterMinutes / 60 })}>
              <Link href="?section=pay&breaks=1" className={linkClass}>{t('edit')}</Link>
              <Panel title={breakText('title')} param="breaks">
                <p className={`mb-6 ${mutedClass}`}>{breakText('description')}</p>
                <BreakRuleForm key={`breaks-${access.businessId}`} initial={breakRule} />
              </Panel>
            </Row>
          )}
          {kioskRead && 'devices' in kioskRead && <li className="border-b border-zinc-200 py-4 dark:border-zinc-800"><Link href="/owner/attendance/tips" className={linkClass}>{tipsText('title')}</Link></li>}
        </ul>
        <p className={`mt-4 ${mutedClass}`}>{settings('pay.supplements')} <Link href="/owner/payroll?tab=settings" className={linkClass}>{settings('pay.supplementsLink')}</Link></p>
      </Block></SettingsSection>

      {section === 'integrations' && <SettingsSection value="integrations" initial={section}>
        <CalendarConnection request={request} result={typeof calendarResult === 'string' ? calendarResult : undefined} />
        <div className="mt-12 border-t border-zinc-300 pt-8 dark:border-zinc-700">
          <ApiTokensSection tokens={tokens} reloadPath="/owner/setup?section=integrations" />
          {business && <div className="mt-10"><AgentConnect subdomain={business.subdomain} /></div>}
        </div>
      </SettingsSection>}

      <SettingsSection value="locations" initial={section}><Block id="setup-locations" help={sectionHelp('locations')} title={t('locations.title')} action={(
        <Panel title={t('addLocation')} trigger={<><Plus size={18} {...icon} />{t('addLocation')}</>} triggerClassName={`${secondaryButtonClass} inline-flex items-center gap-2`} param="add" paramValue="location">
          <LocationForm calendarConnectAvailable={calendarOAuthConfig() !== null} calendarConnected={calendarConnected} calendarEmail={calendarEmail} extraWeeksHelp={t('locations.help')} />
        </Panel>
      )}>
        {!locations ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/setup?section=locations" />
          : locations.length === 0 ? <p className={mutedClass}>{t('locationsNone')}</p> : (
            <ul className="[&>li]:mb-2 [&>li]:rounded-md [&>li]:border [&>li]:border-zinc-200 [&>li]:bg-zinc-50 [&>li]:px-4 [&>li]:py-3 dark:[&>li]:border-zinc-700 dark:[&>li]:bg-zinc-900">
              {locations.map((location) => (
                <li key={location.id} className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0"><p className="text-base font-medium leading-7">{location.name}</p><p className={mutedClass}>{people(holding(location.id))}</p></div>
                    <div className="flex items-center gap-2">
                      {scheduling && <Link href={`/owner/locations/${location.id}/staffing`} aria-label={t('staffingLink')} title={t('staffingLink')} className={`${linkClass} min-w-11 justify-center gap-2`}><UsersThree size={18} {...icon} /><span className="sr-only sm:not-sr-only">{t('staffingLink')}</span></Link>}
                      {scheduling && <HelpPopover label={sectionHelp('staffing').label}>{sectionHelp('staffing').text}</HelpPopover>}
                      <RowMenu name={location.name} editHref={calendarEmail || calendarOAuthConfig() !== null || kioskDevices(location.id) ? `?section=locations&location=${location.id}` : undefined} editLabel={t('locationAdvanced')} removeEndpoint={`/api/owner/locations/${location.id}`} />
                    </div>
                  </div>
                  <LocationForm inline location={location} calendarEmail={calendarEmail} />
                  <Panel title={location.name} param="location" paramValue={location.id}>
                    <LocationForm calendarConnectAvailable={calendarOAuthConfig() !== null} calendarConnected={calendarConnected} location={location} calendarEmail={calendarEmail} extraWeeksHelp={t('locations.help')} />
                    {kioskDevices(location.id) && <KioskDevices locationId={location.id} locationName={location.name} devices={kioskDevices(location.id)!} continueSetup={params.location === location.id && params.kioskStep === 'enrol'} />}
                  </Panel>
                </li>
              ))}
            </ul>
          )}
      </Block>

      <div className="mt-6 border-t border-zinc-300 pt-4 dark:border-zinc-700">
        <p className={mutedClass}>{settings('peopleHelp')}</p>
        {employees && <p className={`mt-1 ${mutedClass}`}>{[t('peopleCount', { count: employees.length }), pending > 0 && t('invitationsPending', { count: pending })].filter(Boolean).join(' · ')}</p>}
        <Link href="/owner/employees" className={linkClass}>{settings('managePeople')}</Link>
      </div></SettingsSection>

        </div>
      </div>
    </main>
  );
}
