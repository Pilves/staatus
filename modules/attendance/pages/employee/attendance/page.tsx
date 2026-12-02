import { pageRequest } from '@/lib/auth/page-request';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { EmployeeEntryEditor } from '@/modules/attendance/components/employee/entry-editor';
import { listMyRecentEntries } from '@/modules/attendance/server/corrections';
import { clockedHours, groupShiftEntries } from '@/modules/attendance/server/employee-shift-totals';
import { localParts } from '@/modules/scheduling/rules/zoned';
import { ClockButton } from '@/modules/attendance/components/employee/clock-button';
import { Hint } from '@/components/onboarding/hint';
import { LoadError } from '@/components/kit/load-error';
import type { TodayShift } from '@/modules/attendance/server/clock';
import { readMyToday } from '@/modules/attendance/server/employee-page-read';
import { employeeOnboarding } from '@/lib/onboarding/facts';
import { timeFormat } from '@/lib/i18n/dates';
import { pickHint } from '@/lib/onboarding/hint';
import { pageRead } from '@/lib/http/page-read';

export async function generateMetadata() {
  const t = await getTranslations('EmployeeAttendance');
  return { title: t('pageTitle') };
}

/** Text, never colour: what has happened on a shift today (AGENTS.md front-end). */
function shiftState(shift: TodayShift): 'working' | 'done' | 'notStarted' {
  if (shift.entries.some((entry) => entry.status === 'open')) return 'working';
  return shift.entries.length > 0 ? 'done' : 'notStarted';
}

export default async function EmployeeAttendancePage() {
  const t = await getTranslations('EmployeeAttendance');
  const locale = await getLocale();
  const request = await pageRequest();
  const [[settled, recentSettled], onboarding] = await Promise.all([Promise.allSettled([readMyToday(), listMyRecentEntries(request)]), employeeOnboarding(request)]);
  const recent = recentSettled.status === 'fulfilled' && 'entries' in recentSettled.value ? recentSettled.value : null;
  const onboard = await getTranslations('Onboarding');
  // Said on load rather than after a tap that cannot succeed (§3.11).
  if (settled.status === 'fulfilled' && 'error' in settled.value && (settled.value.error === 'attendance_disabled' || settled.value.error === 'clock_in_disabled')) {
    return (
      <main>
        <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
        <p className="mt-3 max-w-prose text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('clockInDisabled')}</p>
        {recent && <RecentEntries data={recent} />}
      </main>
    );
  }
  const read = pageRead(settled, {});
  if ('denied' in read) return <AccessDenied />;
  const data = 'ok' in read ? read.ok : null;

  // Every time on this screen is formatted in the tenant's zone on the server,
  // so the phone's own clock setting cannot relabel a working-time record.
  const timeZone = data?.timeZone ?? 'UTC';
  const time = timeFormat(locale, timeZone);
  const clock = (iso: string) => time.format(new Date(iso));
  const shifts = [...(data?.shifts ?? [])].sort((a, b) => b.startsAt.localeCompare(a.startsAt));
  const now = new Date();
  const hours = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const hint = onboarding && pickHint('employeeAttendance', { ...onboarding, clockInShowing: !!data && !data.open });
  const clockLabels = { clockIn: t('clockIn'), clockOut: t('clockOut') };

  return (
    <main>
      <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>

      {!data
        ? <LoadError message={t('loadError')} reload={t('reload')} path="/employee/attendance" />
        : (
          <>
            <section aria-labelledby="clock-state" className="mt-10">
              <h2 id="clock-state" className="sr-only">{t('stateTitle')}</h2>
              <p className="border-l-2 border-accent py-1 pl-5 text-2xl font-medium">
                {data.open
                  ? t('activeSince', { time: clock(data.open.clockedInAt), location: data.open.locationName })
                  : t('idle')}
              </p>
              <div className="mt-6">
                <ClockButton
                  clockedIn={data.open !== null}
                  shifts={shifts.filter((shift) => shift.startable).map((shift) => ({
                    id: shift.shiftId,
                    label: `${clock(shift.startsAt)}–${clock(shift.endsAt)} · ${shift.locationName}`,
                  }))}
                  locations={data.locations}
                  timeZone={timeZone}
                />
                {hint === 'hintClockIn' && <Hint className="mt-4" text={onboard('hintClockIn', clockLabels)} />}
              </div>
            </section>

            <section aria-labelledby="today-shifts" className="mt-10">
              <h2 id="today-shifts" className="text-lg font-medium">{t('todayTitle')}</h2>
              {shifts.length === 0
                ? <p className="mt-4 text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('empty')}</p>
                : (
                  <ul className="mt-5 divide-y divide-zinc-300 dark:divide-zinc-700">
                    {shifts.map((shift) => (
                      <li key={shift.shiftId} className="py-6">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                          <p className="text-base font-medium">{clock(shift.startsAt)}–{clock(shift.endsAt)}</p>
                          <span className="text-sm text-zinc-600 dark:text-zinc-400">
                            <span className="sr-only">{t('statusLabel')}: </span>{t(`state_${shiftState(shift)}`)}
                          </span>
                        </div>
                        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{shift.locationName} · {shift.roleName}</p>
                        <p className="mt-2 text-sm">{t('scheduledHours', { hours: hours.format((new Date(shift.endsAt).getTime() - new Date(shift.startsAt).getTime()) / 3_600_000) })} · {t('clockedHours', { hours: hours.format(clockedHours(shift.entries, now)) })}</p>
                        {shift.entries.map((entry) => (
                          <p key={entry.id} className="mt-2 text-sm">
                            {clock(entry.clockedInAt)}–{entry.clockedOutAt ? clock(entry.clockedOutAt) : t('stillOpen')}
                          </p>
                        ))}
                      </li>
                    ))}
                  </ul>
                )}
            </section>
            {recent ? <RecentEntries data={recent} /> : <LoadError message={t('loadError')} reload={t('reload')} path="/employee/attendance" />}
          </>
        )}
    </main>
  );
}

async function RecentEntries({ data }: { data: { timeZone: string; entries: ({ id: string; shiftId: string | null; status: string; scheduledStartAt: string | null; scheduledEndAt: string | null; clockedInAt: string; clockedOutAt: string | null; locationName: string })[]; missing: { shiftId: string; startsAt: string; endsAt: string; locationName: string; roleName: string }[] } }) {
  const t = await getTranslations('EmployeeClockEdit');
  const locale = await getLocale();
  const attendance = await getTranslations('EmployeeAttendance');
  const hours = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const now = new Date();
  const stamp = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: data.timeZone });
  const wall = (iso: string) => {
    const local = localParts(new Date(iso), data.timeZone);
    return `${local.date}T${String(Math.floor(local.minutes / 60)).padStart(2, '0')}:${String(local.minutes % 60).padStart(2, '0')}`;
  };
  return <>
    {data.missing.length > 0 && <section aria-labelledby="missing-entries" className="mt-10"><h2 id="missing-entries" className="text-lg font-medium">{t('missing')}</h2>
      <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('missingHelp')}</p>
      <ul className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">{[...data.missing].sort((a, b) => b.startsAt.localeCompare(a.startsAt)).map(shift => <li key={shift.shiftId} className="space-y-2 py-4">
        <p className="text-sm">{stamp.format(new Date(shift.startsAt))} – {stamp.format(new Date(shift.endsAt))}</p>
        <p className="text-sm">{shift.locationName} · {shift.roleName}</p>
        <EmployeeEntryEditor id={shift.shiftId} context={`${stamp.format(new Date(shift.startsAt))} – ${stamp.format(new Date(shift.endsAt))} · ${shift.locationName} · ${shift.roleName}`} missing start={wall(shift.startsAt)} end={wall(shift.endsAt)} timeZone={data.timeZone} />
      </li>)}</ul>
    </section>}
    <section aria-labelledby="recent-entries" className="mt-10"><h2 id="recent-entries" className="text-lg font-medium">{t('recent')}</h2>
    {data.entries.length === 0 ? <p className="mt-3 text-sm">{t('empty')}</p> : <ul className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">{groupShiftEntries(data.entries).map(group => <li key={group[0].shiftId ?? group[0].id} className="space-y-2 py-4">
      <p className="text-sm">{group[0].locationName}</p>
      <p className="text-sm">{group[0].scheduledStartAt && group[0].scheduledEndAt && <>{attendance('scheduledHours', { hours: hours.format((new Date(group[0].scheduledEndAt).getTime() - new Date(group[0].scheduledStartAt).getTime()) / 3_600_000) })} · </>}{attendance('clockedHours', { hours: hours.format(clockedHours(group, now)) })}</p>
      {group.map(entry => <div key={entry.id} className="space-y-2">
        <p className="text-sm">{stamp.format(new Date(entry.clockedInAt))} – {entry.clockedOutAt ? stamp.format(new Date(entry.clockedOutAt)) : t('open')}{entry.status === 'voided' && ` · ${t('voided')}`}</p>
        {entry.status !== 'voided' && <EmployeeEntryEditor id={entry.id} context={`${stamp.format(new Date(entry.clockedInAt))}${entry.clockedOutAt ? ` – ${stamp.format(new Date(entry.clockedOutAt))}` : ` · ${t('open')}`} · ${entry.locationName}`} start={wall(entry.clockedInAt)} end={entry.clockedOutAt ? wall(entry.clockedOutAt) : null} timeZone={data.timeZone} />}
      </div>)}
    </li>)}</ul>}
    </section>
  </>;
}
