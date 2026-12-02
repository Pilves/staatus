import { requireEmployeeWelcome } from '@/lib/notifications/welcome-page';
import { InstallApp } from '@/components/pwa/install-app';
import Link from 'next/link';
import { Bell, CalendarBlank, CalendarDots, ChartBar, CaretLeft, CaretRight, ChatCircleDots, DeviceTablet, DownloadSimple, SunHorizon } from '@phosphor-icons/react/dist/ssr';
import { ConnectedApps } from '@/components/employee/connected-apps';
import { listAgentGrants } from '@/lib/auth/agent-token';
import { oauthUrls } from '@/lib/auth/oauth';
import { icon } from '@/components/icon';
import { MeAccountRows, RowIcon } from '@/components/employee/me-rows';
import { PhotoForm } from '@/components/employee/photo-form';
import { readMyPhotoUrl } from '@/lib/people/photo';
import { ProfileForm } from '@/components/employee/profile-form';
import { setLocale } from '@/components/locale-switcher';
import { SettingsNav } from '@/components/settings/settings-nav';
import { listWorkplaces } from '@/lib/auth/workplaces';
import { personName } from '@/lib/people/person-name';
import { readMyProfile } from '@/lib/people/profile';
import { employeeAccess } from '@/lib/auth/employee-access';
import { requirePageAccess } from '@/lib/auth/page-access';
import { pageRequest } from '@/lib/auth/page-request';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { WeekdayPreferences } from '@/modules/scheduling/components/employee/weekday-preferences';
import { readMyWeekdays } from '@/modules/scheduling/server/weekday-preferences';
import { HoursWish } from '@/modules/scheduling/components/employee/hours-wish';
import { CalendarPreference } from '@/modules/scheduling/components/employee/calendar-preference';
import { CalendarFeed } from '@/modules/scheduling/components/employee/calendar-feed';
import { countFeedLinks } from '@/modules/scheduling/server/calendar/feed';
import { PreferenceForm } from '@/modules/scheduling/components/employee/preference-form';
import { ChannelPreference } from '@/components/notifications/channel-preference';
import { moduleAvailable } from '@/lib/modules/availability';
import { pushConfig } from '@/lib/notifications/push-config';
import { readNotificationSettings } from '@/lib/notifications/settings';
import { readTheme, ThemeSwitcher } from '@/components/theme-switcher';
import { LoadError } from '@/components/kit/load-error';
import { readMyHoursWish } from '@/modules/scheduling/server/employee-hours';
import { readMyCalendar } from '@/modules/scheduling/server/employee-calendar';
import { isCalendarConfigured } from '@/lib/calendar/auth';
import { readMyPreference } from '@/modules/scheduling/server/employee-preferences';
import { pageRead } from '@/lib/http/page-read';
import { MyReports } from '@/modules/scheduling/components/employee/my-reports';
import { readMyMonthReport } from '@/modules/scheduling/server/employee-month';
import { parseMonth } from '@/modules/scheduling/server/team-calendar-view';
import { KioskPinForm } from '@/modules/attendance/components/kiosk/kiosk-pin-form';
import { readMyKioskPin } from '@/modules/attendance/server/kiosk';

/** Account settings stay available independently of paid scheduling access. */


export async function generateMetadata() {
  const t = await getTranslations('EmployeePreferences');
  return { title: t('pageTitle') };
}

export default async function EmployeePreferencesPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  await requireEmployeeWelcome();
  const identity = await requirePageAccess();
  if (!identity || identity.access.kind !== 'tenant') return <AccessDenied />;
  const { businessId } = identity.access;
  const t = await getTranslations('EmployeePreferences');
  const hours = await getTranslations('EmployeeHoursWish');
  const portability = await getTranslations('Portability');
  const calendarText = await getTranslations('EmployeeCalendar');
  const shell = await getTranslations('Shell');
  const feedText = await getTranslations('EmployeeCalendarFeed');
  const notifications = await getTranslations('Notifications');
  const theme = await getTranslations('ThemeSwitcher');
  const settingsText = await getTranslations('Settings');
  const kiosk = await getTranslations('Kiosk');
  const agents = await getTranslations('EmployeeAgents');
  const reports = await getTranslations('EmployeeReports');
  const profileText = await getTranslations('EmployeeProfile');
  const photoText = await getTranslations('EmployeePhoto');
  const locale = await getLocale();

  const request = await pageRequest();
  const query = await searchParams;
  const employee = await employeeAccess(request);
  const [settled, wishSettled, reportSettled] = await Promise.allSettled([
    readMyPreference(request), readMyHoursWish(request), readMyMonthReport(request, parseMonth(query?.month) ?? undefined),
  ]);
  const result = 'error' in employee ? { unavailable: true } : pageRead(settled, { optionalModule: true });
  const weekdayRead = 'error' in employee ? { unavailable: true } : pageRead((await Promise.allSettled([readMyWeekdays(request)]))[0], { optionalModule: true });
  const weekdayText = await getTranslations('WeekdayPreferences');
  const current = 'ok' in result ? result.ok.preference : null;
  const wishRead = 'error' in employee ? { unavailable: true } : pageRead(wishSettled, { optionalModule: true });
  const wish = 'ok' in wishRead ? wishRead.ok.wish : null;
  const reportRead = 'error' in employee ? { unavailable: true } : pageRead(reportSettled, { optionalModule: true });
  // No service account on the platform: there is nothing to choose (§3.5).
  const calendarRead = 'error' in employee || !isCalendarConfigured()
    ? { unavailable: true }
    : pageRead((await Promise.allSettled([readMyCalendar(request)]))[0], { optionalModule: true });
  const calendar = 'ok' in calendarRead ? calendarRead.ok.calendar : null;
  // The feed needs no Google at all (ADR 0031): every employee with Scheduling gets it.
  const feedRead = 'error' in employee ? { unavailable: true } : pageRead((await Promise.allSettled([countFeedLinks(request)]))[0], { optionalModule: true });
  const feedLinks = 'ok' in feedRead ? feedRead.ok.count : null;
  // Null when attendance is off for this workplace: no kiosk, no PIN to set.
  const kioskPin = 'error' in employee ? null : await readMyKioskPin(request).catch(() => null);
  // Who this is, for the profile header: the employee's own name, else the
  // signed-in address (a member without an employee record here). The last
  // two feed the Me rows' current values: the channels any update goes out
  // on, and the theme this device chose.
  const [profile, workplaces, photoUrl, channels, themeChoice] = await Promise.all([
    'error' in employee ? null : readMyProfile(employee.businessId, employee.employeeId).catch(() => null),
    listWorkplaces(identity.user.id).catch(() => []),
    'error' in employee ? null : readMyPhotoUrl(employee.businessId, employee.employeeId).catch(() => null),
    readNotificationSettings(request).then((read) => 'settings' in read
      ? [...new Set(Object.values(read.settings.preferences).flat())] : null).catch(() => null),
    readTheme(),
  ]);
  const name = profile ? personName(profile, locale) : identity.user.email;
  const initials = (profile ? `${profile.firstName[0] ?? ''}${profile.lastName[0] ?? ''}` : identity.user.email[0] ?? '').toUpperCase();
  const workplace = workplaces.find((item) => item.businessId === businessId)?.name ?? '';

  const iconProps = { size: 20, ...icon } as const;
  const channelValue = channels === null ? undefined
    : channels.length === 0 ? t('inAppOnly')
      : channels.map((channel) => notifications(channel)).join(' · ');
  const scheduleValue = [current && t(`preference_${current}`), wish?.desired != null && t('wishValue', { hours: wish.desired })].filter(Boolean).join(' · ') || undefined;
  const calendarValue = feedLinks ? t('feedOn') : calendar ? calendarText(calendar.mode) : feedLinks === 0 ? t('calendarOff') : undefined;
  // The owner Settings' order and look (owner, 2026-10-27): each entry names its icon for the side list, and the
  // display, which changes nothing for anyone else, comes last on its own.
  const sections = [
    // The person's own details; a member without an employee record here has none.
    ...(profile ? [{ value: 'profile', label: profileText('title'), icon: null, glyph: 'profile' }] : []),
    { value: 'notifications', label: notifications('title'), icon: <Bell {...iconProps} />, glyph: 'notifications', current: channelValue },
    ...(!('unavailable' in result) || !('unavailable' in wishRead) ? [{ value: 'schedule', label: t('scheduleSection'), icon: <CalendarDots {...iconProps} />, glyph: 'myschedule', current: scheduleValue }] : []),
    ...(!('unavailable' in feedRead) || !('unavailable' in calendarRead) ? [{ value: 'calendar', label: feedText('section'), icon: <CalendarBlank {...iconProps} />, glyph: 'schedule', current: calendarValue }] : []),
    ...(!('unavailable' in reportRead) ? [{ value: 'reports', label: reports('title'), icon: <ChartBar {...iconProps} />, glyph: 'reports' }] : []),
    ...(kioskPin ? [{ value: 'kiosk', label: kiosk('pinMeTitle'), icon: <DeviceTablet {...iconProps} />, glyph: 'kiosk' }] : []),
    ...(!('error' in employee) ? [{ value: 'apps', label: agents('section'), icon: <ChatCircleDots {...iconProps} />, glyph: 'apps' }] : []),
    ...(!('error' in employee) ? [{ value: 'data', label: t('dataTitle'), icon: <DownloadSimple {...iconProps} />, glyph: 'data' }] : []),
    { value: 'appearance', label: settingsText('display.title'), icon: <SunHorizon {...iconProps} />, glyph: 'display', current: theme(themeChoice), separate: true },
  ];
  const requested = query?.section;
  // No section, or one this person does not have: the profile page itself.
  const section = typeof requested === 'string' && sections.some((item) => item.value === requested) ? requested : null;
  const reloadPath = `/employee/preferences?section=${section}`;
  // Hidden, not disabled, without a VAPID key pair: there is nothing to turn on.
  const pushPublicKey = pushConfig()?.publicKey;
  const headingClass = 'text-xl font-medium';
  const mutedClass = 'mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400';
  const groupClass = 'mb-2 mt-8 text-sm font-medium text-zinc-600 dark:text-zinc-400';
  const rowClass = 'flex min-h-14 items-center gap-3 px-1 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

  if (section === null) {
    return (
      <main>
        <header className="flex flex-col items-center text-center">
          {profile ? <Link href="/employee/preferences?section=profile#photo" aria-label={photoText('edit')}
            className="rounded-full focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
            {photoUrl ? (
              // Authenticated image must bypass the shared image optimizer.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={photoUrl} alt={photoText('photo')} width={80} height={80} className="size-20 rounded-full object-cover" />
            ) : <span aria-hidden className="inline-flex size-20 items-center justify-center rounded-full bg-accent/15 text-2xl font-medium text-accent">{initials}</span>}
          </Link> : <span aria-hidden className="inline-flex size-20 items-center justify-center rounded-full bg-accent/15 text-2xl font-medium text-accent">{initials}</span>}
          <h1 className="mt-4 text-2xl font-medium text-balance">{name}</h1>
          {name !== identity.user.email && <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{identity.user.email}</p>}
        </header>
        <h2 className={groupClass}>{t('accountGroup')}</h2>
        <MeAccountRows workplace={workplace} workplaces={workplaces.length > 1 ? workplaces.map((item) => ({ businessId: item.businessId, name: item.name, current: item.businessId === businessId })) : []} setLocale={setLocale}
          profile={profile ? { href: '/employee/preferences?section=profile', label: profileText('title') } : undefined} />
        <h2 className={groupClass}>{t('settingsTitle')}</h2>
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {sections.filter((item) => item.icon).map((item) => <li key={item.value}>
            <Link href={`/employee/preferences?section=${item.value}`} className={rowClass}>
              <RowIcon>{item.icon}</RowIcon>{item.label}
              <span className="ml-auto flex min-w-0 items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
                {'current' in item && item.current && <span className="truncate">{item.current}</span>}
                <CaretRight size={16} {...icon} className="shrink-0" />
              </span>
            </Link>
          </li>)}
        </ul>
      </main>
    );
  }

  return (
    <main>
      <Link href="/employee/preferences" className="mb-4 inline-flex min-h-11 items-center gap-1 text-sm text-zinc-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent hover:underline dark:text-zinc-400">
        <CaretLeft size={16} {...icon} />{t('title')}
      </Link>
      <header className="mb-8">
        <h1 className="text-3xl font-medium text-balance">{t('settingsTitle')}</h1>
        <p className={mutedClass}>{t('settingsDescription')}</p>
      </header>
      <div className="md:grid md:grid-cols-[11rem_minmax(0,1fr)] md:gap-10">
        <SettingsNav basePath="/employee/preferences" label={t('sectionsNavLabel')} loading={shell('loading')} current={section} items={sections} />
        <div className="min-w-0">
          {section === 'profile' && profile && <section aria-labelledby="profile">
            <h2 id="profile" className={headingClass}>{profileText('title')}</h2>
            <p className={mutedClass}>{profileText('description')}</p>
            <div className="mt-6"><ProfileForm profile={profile} /></div>
            <div id="photo" className="mt-8 scroll-mt-6"><PhotoForm initialPhotoUrl={photoUrl} /></div>
          </section>}

          {section === 'notifications' && <section id="channel" aria-label={notifications('title')}>
            <ChannelPreference pushPublicKey={pushPublicKey} tasks={moduleAvailable('tasks')} />
          </section>}

          {section === 'schedule' && <section aria-labelledby="schedule-settings">
            <h2 id="schedule-settings" className={headingClass}>{t('scheduleSection')}</h2>
            <p className={mutedClass}>{t('description')}</p>
            <div className="mt-6 space-y-8">
              {!('unavailable' in wishRead) && <section aria-labelledby="hours-wish">
                <h3 id="hours-wish" className="text-base font-medium">{hours('titleMonth')}</h3>
                {wish ? <HoursWish wish={wish} labelledBy="hours-wish" /> : <LoadError message={t('loadError')} reload={t('reload')} path={reloadPath} />}
              </section>}
              {!('unavailable' in weekdayRead) && <section aria-labelledby="weekdays"><h3 id="weekdays" className="text-base font-medium">{weekdayText('title')}</h3>{'ok' in weekdayRead ? <WeekdayPreferences initial={weekdayRead.ok.choices} /> : <LoadError message={t('loadError')} reload={t('reload')} path={reloadPath} />}</section>}
              {!('unavailable' in result) && <section aria-labelledby="preference">
                <h3 id="preference" className="text-base font-medium">{t('preferenceTitle')}</h3>
                {current === null ? <LoadError message={t('loadError')} reload={t('reload')} path={reloadPath} /> : <PreferenceForm current={current} />}
                <p className={mutedClass}>{t('softNote')}</p>
              </section>}
            </div>
          </section>}

          {section === 'reports' && <section aria-labelledby="my-reports">
            <h2 id="my-reports" className={headingClass}>{reports('title')}</h2>
            <p className={mutedClass}>{reports('description')}</p>
            <div className="mt-6">{'ok' in reportRead ? <MyReports report={reportRead.ok} /> : <LoadError message={reports('loadError')} reload={t('reload')} path={reloadPath} />}</div>
          </section>}

          {section === 'calendar' && <section aria-labelledby="calendar-feed">
            {!('unavailable' in feedRead) && <>
              <h2 id="calendar-feed" className={headingClass}>{feedText('title')}</h2>
              <p className={mutedClass}>{feedText('description')}</p>
              <div className="mt-6">{feedLinks !== null
                ? <CalendarFeed activeLinks={feedLinks} calendarName={feedText('calendarName')} />
                : <LoadError message={t('loadError')} reload={t('reload')} path={reloadPath} />}</div>
            </>}
            {!('unavailable' in calendarRead) && <section aria-labelledby="google-calendar" className="mt-10">
              <h2 id="google-calendar" className={headingClass}>{calendarText('title')}</h2>
              <p className={mutedClass}>{calendarText('description')}</p>
              <div className="mt-6">{calendar ? <CalendarPreference current={calendar} /> : <LoadError message={t('loadError')} reload={t('reload')} path={reloadPath} />}</div>
            </section>}
          </section>}

          {section === 'kiosk' && kioskPin && <section aria-labelledby="kiosk-pin">
            <h2 id="kiosk-pin" className={headingClass}>{kiosk('pinMeTitle')}</h2>
            <div className="mt-6"><KioskPinForm endpoint="/api/employee/me/kiosk-pin" set={kioskPin.set} help="pinMeHelp" /></div>
          </section>}

          {section === 'apps' && !('error' in employee) && <section aria-labelledby="ai-apps">
            {await listAgentGrants(employee).then(
              (grants) => <ConnectedApps endpoint={oauthUrls(request.headers.get('host') ?? '').resource} grants={grants} />,
              () => <LoadError message={t('loadError')} reload={t('reload')} path={reloadPath} />,
            )}
          </section>}

          {section === 'appearance' && <section aria-labelledby="appearance">
            <h2 id="appearance" className={headingClass}>{settingsText('display.title')}</h2>
            <p className={mutedClass}>{t('appearanceDescription')}</p>
            <div className="mt-6"><ThemeSwitcher /></div>
            <div className="mt-8 empty:hidden"><InstallApp /></div>
          </section>}

          {section === 'data' && <section aria-labelledby="my-data">
            <h2 id="my-data" className={headingClass}>{t('dataTitle')}</h2>
            <p className={mutedClass}>{portability('downloadHint')}</p>
            <a href="/api/employee/me/export" download
              className="mt-6 inline-flex min-h-11 items-center rounded-md text-sm font-medium underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{portability('download')}</a>
          </section>}
        </div>
      </div>
    </main>
  );
}
