import type { ReactNode } from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { CheckCircle, LockSimple } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { calendarServiceAccount, type LocationSummary } from '@/lib/people/locations';
import type { OwnerSetup } from '@/modules/scheduling/server/setup';
import { calendarOAuthConfig } from '@/lib/calendar/oauth';
import type { CalendarStatus } from '@/modules/scheduling/server/calendar/prompt';
import { buttonClass } from '@/components/kit/form-styles';
import { LocationForm } from '@/components/people/location-form';
import { PeriodForm } from './period-form';
import { RoleForm } from '@/components/people/role-form';
import { CalendarResult } from './calendar-result';
import { SetupFocus } from './setup-focus';

/**
 * The guided owner setup (the project documentation §3.1, the configure
 * half).
 *
 * One ordered list. Step N+1 stays locked, with its reason in words, until
 * step N holds real data — and "holds real data" is recomputed from the
 * database on every render by `getOwnerSetup`, never stored as a flag.
 *
 * The open step renders the *existing* create form, not a copy of it. Those
 * forms already call `router.refresh` when a save succeeds, which re-renders
 * this server component against the new rows; that refresh is the whole unlock
 * mechanism, so nothing here needs browser state and this file stays a server
 * component.
 *
 * A locked step carries no interactive element at all. That is deliberate: the
 * fastest way to reduce the controls on a setup surface is to not render the
 * ones that cannot be used yet.
 *
 * Google Calendar comes last, just before the first publish, so that publish
 * already reaches everyone's calendar. It is optional: never locked, never
 * counted in the progress, and it does not keep the checklist from finishing.
 * It shows only when the platform has calendar OAuth (`calendar` not null).
 */

type Step = {
  key: 'locations' | 'roles' | 'people' | 'staffing' | 'period';
  done: boolean;
  /** Filled once the step is done: the short answer to "how much?" */
  summary: string;
  manage: string;
  /** What the owner does while this step is the open one. */
  body: ReactNode;
};

/** Every step below holds data; `/owner` then hands over to Today. */
export function setupComplete(setup: OwnerSetup) {
  return [setup.locations, setup.roles, setup.schedulableEmployees, setup.staffingTargets, setup.periods]
    .every((n) => n > 0);
}

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
const helpClass = 'text-sm leading-6 text-zinc-600 dark:text-zinc-400';
const metaClass = 'ml-auto flex items-center gap-1.5 text-sm font-normal text-zinc-600 dark:text-zinc-400';

export async function SetupFlow({
  setup, locations, today, calendar = null, calendarResult,
}: {
  setup: OwnerSetup;
  locations: LocationSummary[];
  /** The tenant's calendar day, the role step's default rate date. */
  today?: string;
  calendar?: CalendarStatus | null;
  /** `?calendar=` after a connection started here returns (`/api/owner/calendar/connect`). */
  calendarResult?: string;
}) {
  const t = await getTranslations('OwnerSetup');
  const people = await getTranslations('OwnerEmployees');
  const calendarCopy = await getTranslations('CalendarConnect');

  const staffingPath = setup.firstLocationId
    ? `/owner/locations/${setup.firstLocationId}/staffing`
    : '/owner/setup';
  // `from=setup` makes People and Staffing offer the way back once the step holds data.
  const staffingFromSetup = setup.firstLocationId ? `${staffingPath}?from=setup` : staffingPath;

  const steps: Step[] = [
    {
      key: 'locations',
      done: setup.locations > 0,
      summary: t('locations.summary', { count: setup.locations }),
      manage: '/owner/setup?section=locations',
      body: <LocationForm calendarConnectAvailable={calendarOAuthConfig() !== null} calendarEmail={calendarServiceAccount()} />,
    },
    {
      key: 'roles',
      done: setup.roles > 0,
      summary: t('roles.summary', { count: setup.roles }),
      manage: '/owner/employees/roles',
      body: <RoleForm today={today} />,
    },
    {
      key: 'people',
      done: setup.schedulableEmployees > 0,
      summary: t('people.summary', { count: setup.schedulableEmployees }),
      manage: '/owner/employees',
      // People are added in one place, the panel on People (§3.9a deep link).
      body: <Link href="/owner/employees?add=1&from=setup" className={linkClass}>{people('add')}</Link>,
    },
    {
      key: 'staffing',
      done: setup.staffingTargets > 0,
      summary: t('staffing.summary', { count: setup.staffingTargets }),
      manage: staffingPath,
      // The only step that opens its own page: the form needs a location
      // chosen, and it renders its own headings.
      body: <Link href={staffingFromSetup} className={linkClass}>{t('staffing.open')}</Link>,
    },
    {
      key: 'period',
      done: setup.periods > 0,
      summary: t('period.summary', { count: setup.periods }),
      manage: '/owner/periods',
      body: <PeriodForm locations={locations} />,
    },
  ];

  const openIndex = steps.findIndex((step) => !step.done);
  // Not `openIndex`: a later step can hold data while an earlier one has been
  // emptied again, so the count is of what is actually there.
  const doneCount = steps.filter((step) => step.done).length;

  return (
    <>
      <SetupFocus />
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
        <p className={helpClass}>{t('progress', { done: doneCount, total: steps.length })}</p>
      </div>
      <p className={`mt-3 max-w-prose ${helpClass}`}>{t('description')}</p>

      <ol className="mt-8 space-y-3">
        {steps.map((step, index) => {
          const open = index === openIndex;
          // A step past the open one that already holds data reads as done,
          // not as locked: deleting the last role must not hide the periods
          // that still exist.
          const locked = index > openIndex && !step.done;
          return (
            <li key={step.key} aria-current={open ? 'step' : undefined} className={`rounded-lg p-5 ${open ? 'border border-zinc-400 bg-zinc-100 dark:border-zinc-600 dark:bg-zinc-900' : 'border border-transparent'}`}>
              <h2 id={`setup-${step.key}`} tabIndex={-1} className="scroll-mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-base font-medium">
                {step.done
                  ? <CheckCircle size={20} {...icon} className="shrink-0" />
                  // Muted only when locked: the open step is the one thing the owner
                  // should act on next, so its number reads at full contrast too.
                  : <span className={`w-5 shrink-0 font-mono text-sm tabular-nums ${locked ? 'text-zinc-600 dark:text-zinc-400' : ''}`}>{index + 1}</span>}
                <span className={locked ? 'text-zinc-600 dark:text-zinc-400' : undefined}>{t(`${step.key}.title`)}</span>
                {step.done && <span className={metaClass}>{step.summary}</span>}
                {locked && (
                  <span className={metaClass}>
                    <LockSimple size={16} {...icon} className="shrink-0" />
                    {t('locked')}
                  </span>
                )}
              </h2>

              {step.done && (
                <p className="mt-1">
                  <Link href={step.manage} className={linkClass}>{t(`${step.key}.manage`)}</Link>
                </p>
              )}

              {locked && <p className={`mt-2 max-w-prose ${helpClass}`}>{t(`${step.key}.locked`)}</p>}

              {open && (
                <div className="mt-4 space-y-4">
                  <p className={`max-w-prose ${helpClass}`}>
                    {step.key === 'people' && setup.employees > 0 && setup.schedulableEmployees === 0
                      ? t('people.needsBoth', { count: setup.employees })
                      : t(`${step.key}.help`)}
                  </p>
                  {step.body}
                </div>
              )}
            </li>
          );
        })}
        {calendar && (
          <li className="rounded-lg border border-zinc-300 p-5 dark:border-zinc-700">
            <h2 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-base font-medium">
              {calendar === 'connected'
                ? <CheckCircle size={20} {...icon} className="shrink-0" />
                : <span className="w-5 shrink-0 font-mono text-sm tabular-nums">{steps.length + 1}</span>}
              <span>{t('calendar.title')}</span>
              <span className={metaClass}>{t(`calendar.status_${calendar}`)}</span>
            </h2>
            <CalendarResult className="mt-2 text-sm" once={calendarResult === 'connected'}
              message={calendarResult === 'connected' || calendarResult === 'failed' ? calendarCopy(calendarResult) : undefined} />
            {calendar === 'connected' ? (
              <p className="mt-1">
                <Link href="/owner/setup?section=calendar" className={linkClass}>{t('calendar.manage')}</Link>
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                <p className={`max-w-prose ${helpClass}`}>{t(calendar === 'reconnect_required' ? 'calendar.reconnectHelp' : 'calendar.help')}</p>
                <form action="/api/owner/calendar/connect" method="post">
                  <input type="hidden" name="from" value="/owner" />
                  <button className={buttonClass}>{t(calendar === 'reconnect_required' ? 'calendar.reconnect' : 'calendar.connect')}</button>
                </form>
              </div>
            )}
          </li>
        )}
      </ol>
    </>
  );
}
