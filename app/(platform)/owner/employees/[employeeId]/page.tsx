import motion from '@/components/people/people-motion.module.css';
import { EmployeeNotificationSummary } from '@/components/notifications/employee-summary';
import { EmployeePairing } from '@/modules/scheduling/components/owner/employee-pairing';
import { getEmployeePairing } from '@/modules/scheduling/server/pairing';
import { PersonColorForm } from '@/modules/scheduling/components/owner/person-color';
import { getPersonColor } from '@/modules/scheduling/server/person-color';
import type { ReactNode } from 'react';
import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { Panel } from '@/components/kit/panel';
import { AvailabilityForm } from '@/modules/scheduling/components/owner/availability-form';
import { LeaveForm } from '@/modules/scheduling/components/employee/leave-form';
import { EmployeeForm, type Held } from '@/components/people/employee-form';
import { EmployeeInviteAction } from '@/components/people/employee-invite-action';
import { LeavingForm } from '@/components/people/leaving-form';
import { ErasureActions, PersonMenu } from '@/components/privacy/erasure-form';
import { LoadError } from '@/components/kit/load-error';
import { ManagerAssignment } from '@/components/people/manager-assignment';
import { AccessHistory } from '@/components/people/access-history';
import { requirePageAccess } from '@/lib/auth/page-access';
import { employeeAccess } from '@/lib/auth/employee-access';
import { weeklyHours } from '@/components/people/weekly-hours';
import { getOwnerHoursBasis } from '@/lib/owner/settings';
import { attendanceTimeZone } from '@/modules/attendance/server/page-read';
import { KioskPinForm } from '@/modules/attendance/components/kiosk/kiosk-pin-form';
import { readEmployeeKioskPin } from '@/modules/attendance/server/kiosk';
import { getAvailability } from '@/modules/scheduling/server/availability';
import { exceptionCount, exceptionRuns } from '@/modules/scheduling/components/owner/exception-runs';
import { localParts } from '@/modules/scheduling/rules/zoned';
import { listCertifications, listHeldCertifications } from '@/modules/scheduling/server/certifications';
import { listEmployees } from '@/lib/people/employees';
import { listErasureRequests, ownerOnlySubjects } from '@/lib/gdpr/requests';
import { listLocations } from '@/lib/people/locations';
import { listAccessChanges, listManagerStates } from '@/lib/people/managers';
import { pageRead } from '@/lib/http/page-read';
import { uuidPattern } from '@/lib/people/input';
import { listRoles } from '@/lib/people/roles';
import { dayFormat } from '@/lib/i18n/dates';

export async function generateMetadata({ params }: { params: Promise<{ employeeId: string }> }) {
  // A malformed id 404s in the page; failing here first keeps this title off that response.
  if (!uuidPattern.test((await params).employeeId)) notFound();
  const t = await getTranslations('OwnerEmployees');
  return { title: t('detailPageTitle') };
}

const actionClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm font-medium underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
const mutedClass = 'text-sm leading-6 text-zinc-600 dark:text-zinc-400';
const weekdays = [1, 2, 3, 4, 5, 6, 7];

function Section({ id, title, action, children }: { id: string; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-8 border-t border-zinc-300 pt-6 dark:border-zinc-700">
      <div className="flex items-center justify-between gap-4">
        <h2 id={id} className="text-lg font-medium">{title}</h2>
        {action}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-4 sm:grid-cols-[10rem_1fr]">
      <dt className={mutedClass}>{term}</dt>
      <dd className="text-base leading-7 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/**
 * One person: Details, Availability and Access read-only,
 * each with the one link that opens its panel; export and erasure behind `⋯`.
 */
export default async function OwnerEmployeePage({ params }: { params: Promise<{ employeeId: string }> }) {
  const t = await getTranslations('OwnerEmployees');
  const tp = await getTranslations('EmployeePairing');
  const ta = await getTranslations('OwnerAvailability');
  const tg = await getTranslations('Gdpr');
  const tk = await getTranslations('Kiosk');
  const tc = await getTranslations('PersonColor');
  const tm = await getTranslations('OwnerManagers');
  const td = await getTranslations('PersonLeaving');
  const tl = await getTranslations('OwnerLeaveRecord');
  const locale = await getLocale();
  const { employeeId } = await params;
  // A location manager manages the people at their locations and
  // their data requests; who manages what stays the owner's. A
  // manager reads a person's access level and never changes it.
  const page = await requirePageAccess(['owner', 'location_manager']);
  if (!page) return <AccessDenied />;
  const owner = page.role === 'owner';
  const request = await pageRequest();
  // The tenant's zone for the timestamps below ("Updated", erasure); a failed
  // read falls back to UTC rather than to the server's own zone.
  const zone = attendanceTimeZone(request).catch(() => null);
  // Null when the module is off or the read fails: the field is then simply absent.
  const kioskPin = readEmployeeKioskPin(request, employeeId).catch(() => null);
  // Same: without the scheduling module, or on a failed read, the colour section is absent.
  const colorRead = getPersonColor(request, employeeId).catch(() => null);
  // A location manager never records their own leave (§3.8); the server refuses it too.
  const ownRead = owner ? null : employeeAccess(request).catch(() => null);
  // Who changed this person's access is the owner's to read, like changing it.
  const historyRead = owner ? listAccessChanges(request, employeeId).catch(() => null) : null;
  // Started with the rest rather than after them: it needs none of their answers.
  const basisRead = getOwnerHoursBasis(request).catch(() => null);
  const settled = await Promise.allSettled([
    listEmployees(request), listLocations(request), listRoles(request), getAvailability(request, employeeId),
    listManagerStates(request), listCertifications(request), listErasureRequests(request), getEmployeePairing(request, employeeId),
    listHeldCertifications(request, employeeId), ownerOnlySubjects(request),
  ]);
  const timeZone = (await zone) ?? 'UTC';
  const basisResult = await basisRead;
  const basis = basisResult && 'hoursBasis' in basisResult ? basisResult.hoursBasis : 'week';
  const pin = await kioskPin;
  const personColor = await colorRead;
  const own = await ownRead;
  const history = await historyRead;
  const self = !!own && 'employeeId' in own && own.employeeId === employeeId;
  const [employeeRead, locationRead, roleRead, availabilityRead, managerRead, certificationRead, erasureRead, heldRead] = [
    pageRead(settled[0]), pageRead(settled[1]), pageRead(settled[2]), pageRead(settled[3], { optionalModule: true }),
    pageRead(settled[4]), pageRead(settled[5], { optionalModule: true }), pageRead(settled[6]), pageRead(settled[8], { optionalModule: true }),
  ];
  if ([employeeRead, locationRead, roleRead, availabilityRead].some((read) => 'denied' in read)) return <AccessDenied />;
  const employees = 'ok' in employeeRead ? employeeRead.ok.employees : null;
  const employee = employees?.find((row) => row.id === employeeId) ?? null;
  if (employees && !employee) notFound();
  // Pairing refuses an erased person (`not_found`), whose page is the retained
  // record (§2.5), so their read is never settled into a 404.
  const pairingRead = employee?.erasedAt ? { unavailable: true as const } : pageRead(settled[7], { optionalModule: true });
  const locations = 'ok' in locationRead ? locationRead.ok.locations : null;
  const roles = 'ok' in roleRead ? roleRead.ok.roles : null;
  const availability = 'ok' in availabilityRead ? availabilityRead.ok.availability : null;
  const manager = 'ok' in managerRead ? managerRead.ok.managers.find((row) => row.id === employeeId) : undefined;
  // Withdrawn requests stay in the log and the person can be requested again:
  // the live one, if any, is their state, else the latest withdrawn.
  const erasures = 'ok' in erasureRead ? erasureRead.ok.requests.filter((row) => row.employeeId === employeeId) : [];
  const erasure = erasures.find((row) => !row.withdrawnAt) ?? erasures[0];
  // Someone who also works at a location this manager does not run: only an
  // owner downloads or erases their data. The server refuses either
  // way; this only keeps the actions off the page.
  const ownerOnlyRead = pageRead(settled[9]);
  const ownerOnly = 'ok' in ownerOnlyRead && ownerOnlyRead.ok.employeeIds.includes(employeeId);
  const certifications = 'ok' in certificationRead ? certificationRead.ok.certifications : null;
  // A failed read drops the list rather than showing an empty one as the truth.
  const held: Held | null = certifications && 'ok' in heldRead
    ? Object.fromEntries(heldRead.ok.held.map((row) => [row.certificationId, row.issuedDate]))
    : null;
  const path = `/owner/employees/${encodeURIComponent(employeeId)}`;
  // The stored `[deleted]` is a sentinel, not a name to print (§2.5).
  const name = !employee ? t('detailTitle')
    : employee.erasedAt ? t('erasedName') : t('fullName', { firstName: employee.firstName, lastName: employee.lastName });
  // Erasure writes `[deleted]` into the date column (§2.5); it is not a date.
  const dateOfBirth = employee?.dateOfBirth && /^\d{4}-\d{2}-\d{2}$/.test(employee.dateOfBirth) ? employee.dateOfBirth : null;
  const date = (value: string, withYear = false) => dayFormat(locale, {
    day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: value.length === 10 ? 'UTC' : timeZone,
  }).format(new Date(value.length === 10 ? `${value}T00:00:00Z` : value));

  const namesOf = (options: { id: string; name: string }[] | null, ids: string[]) =>
    (options ?? []).filter((option) => ids.includes(option.id)).map((option) => option.name).join(', ');
  const weekdayText = await getTranslations('WeekdayPreferences');
  const hours = employee && weeklyHours(t, employee, basis);
  const contact = employee && [employee.email, employee.phone].filter(Boolean).join(' · ');

  const today = localParts(new Date(), timeZone).date;
  const firm = availability?.entries.filter((entry) => entry.kind === 'hard') ?? [];
  const preferred = availability?.entries.filter((entry) => entry.kind === 'soft') ?? [];
  const upcomingRows = availability?.exceptions.filter((row) => row.exceptionDate >= today) ?? [];
  const upcoming = exceptionRuns(upcomingRows);
  const weekday = (day: number) => dayFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, day)));
  const span = (entry: { startTime: string; endTime: string }) => `${entry.startTime}–${entry.endTime}`;
  const exceptionDay = (value: string) =>
    dayFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));

  return (
    <main className={motion.surface}>
      <div className="flex items-start justify-between gap-4">
        <h1 className="text-3xl font-medium [overflow-wrap:anywhere]">{name}</h1>
        <PersonMenu employeeId={employeeId} name={name} requested={!!erasure && !erasure.withdrawnAt} canExport={!ownerOnly} />
      </div>
      {ownerOnly && <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{tg('ownerOnly')}</p>}
      {erasure && (
        <div className="mt-4 space-y-3">
          <p className="text-base leading-7">
            {erasure.fulfilledAt
              ? tg('erasedOn', { date: date(erasure.fulfilledAt, true) })
              : erasure.withdrawnAt
                ? tg('withdrawnOn', { date: date(erasure.withdrawnAt, true) })
                : tg('requestedOn', { date: date(erasure.requestedAt, true) })}
            {' '}<Link href="/owner/employees/data-requests" className={actionClass}>{tg('log')}</Link>
          </p>
          {!erasure.fulfilledAt && !erasure.withdrawnAt && <ErasureActions requestId={erasure.id} name={name} canErase={!ownerOnly} canWithdraw={owner || (erasure.requestedByUserId === page.user.id && !ownerOnly)} />}
        </div>
      )}

      {/* Two columns on a wide screen, so the page is about half as long: who they are
          and when they work on the left, their sign-in and notifications on the right. */}
      <div className="xl:grid xl:grid-cols-2 xl:gap-x-12">
      <div className="min-w-0">
      <Section id="person-details" title={t('detailsTitle')} action={employee && !employee.erasedAt && locations && roles && (
        <Panel title={t('editTitle')} trigger={t('edit')} triggerClassName={actionClass} param="edit">
          <EmployeeForm employee={employee} hoursBasis={basis} locations={locations} roles={roles} certifications={held && certifications} held={held ?? {}} />
        </Panel>
      )}>
        {!employee || !locations || !roles
          ? <LoadError message={t(employee ? 'optionsError' : 'loadError')} reload={t('reload')} path={path} />
          : (
            <dl className="space-y-2">
              <Fact term={t('roles')}>{namesOf(roles, employee.roleIds) || t('noRoleYet')}</Fact>
              <Fact term={t('locations')}>{namesOf(locations, employee.locationIds) || t('noLocationYet')}</Fact>
              {(hours || employee.desiredWeeklyHours !== null || employee.summedWorkingTime) && (
                <Fact term={t('hours')}>
                  {[
                    hours,
                    employee.desiredWeeklyHours !== null && t(basis === 'month' ? 'wantsMonth' : 'wants', { hours: employee.desiredWeeklyHours }),
                    employee.summedWorkingTime && t('summedWorkingTime'),
                  ].filter(Boolean).join(' · ')}
                </Fact>
              )}
              {contact && <Fact term={t('contact')}>{contact}</Fact>}
              {employee.isMinor
                ? (
                  <Fact term={t('age')}>
                    {[
                      dateOfBirth ? t('minorBorn', { date: date(dateOfBirth, true) }) : t('minorNoBirthDate'),
                      employee.compulsoryEducation && t('inSchool'),
                    ].filter(Boolean).join(' · ')}
                  </Fact>
                )
                : dateOfBirth && <Fact term={t('age')}>{t('born', { date: date(dateOfBirth, true) })}</Fact>}
              {employee.gcalEmail && <Fact term={t('calendar')}>{employee.gcalEmail}</Fact>}
              {held && certifications && Object.keys(held).length > 0 && (
                <Fact term={t('certifications')}>
                  <ul>
                    {certifications.filter((certification) => held[certification.id]).map((certification) => (
                      <li key={certification.id}>{t('certificationIssued', { name: certification.name, date: date(held[certification.id], true) })}</li>
                    ))}
                  </ul>
                </Fact>
              )}
            </dl>
          )}
      </Section>

      {employee && !employee.erasedAt && personColor && 'color' in personColor && (
        <Section id="person-color" title={tc('title')}>
          <PersonColorForm employeeId={employeeId} initial={personColor.color} />
        </Section>
      )}

      {!('unavailable' in availabilityRead) && (
        <Section id="person-availability" title={ta('title')} action={availability && !employee?.erasedAt && (
          <div className="flex flex-wrap justify-end gap-x-6">
            {/* Approved leave is these days' exceptions, so it is recorded here. */}
            {!self && (
              <Panel title={tl('title', { name })} trigger={tl('action')} triggerClassName={actionClass} param="leave">
                <p className={`mb-6 ${mutedClass}`}>{tl('help', { name })}</p>
                <LeaveForm employeeId={employeeId} inPanel />
              </Panel>
            )}
            <Panel title={ta('changeTitle', { name })} trigger={ta('change')} triggerClassName={actionClass} param="availability">
              <AvailabilityForm availability={availability} from={today} />
            </Panel>
          </div>
        )}>
          {!availability ? <LoadError message={ta('loadError')} reload={ta('reload')} path={path} /> : (
            <div className="space-y-3">
              {availability.weekdayPreferences?.length ? <div><h3 className="font-medium">{weekdayText('title')}</h3><ul>{availability.weekdayPreferences.map(choice => <li key={choice.weekday}>{weekday(choice.weekday)} · {weekdayText(choice.choice === 'want' ? 'want' : 'cannot')}</li>)}</ul></div> : null}
              {availability.updatedAt && <p className={mutedClass}>{ta('updated', { date: date(availability.updatedAt) })}</p>}
              {firm.length === 0 ? <p className="text-base leading-7">{ta('anyTime')}</p> : (
                <ul aria-label={ta('templateTitle')} className="grid gap-x-2 sm:grid-cols-7">
                  {weekdays.map((day) => {
                    const windows = firm.filter((entry) => entry.weekday === day);
                    return (
                      <li key={day} className="flex justify-between gap-4 border-b border-zinc-200 py-1 sm:block sm:border-b-0 dark:border-zinc-800">
                        <span className={mutedClass}>{weekday(day)}</span>
                        <span className="block text-sm leading-6 tabular-nums">
                          {windows.length ? windows.map(span).join(', ') : ta('off')}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {preferred.length > 0 && (
                <p className="text-sm leading-6">
                  {ta('prefers', { windows: preferred.map((entry) => `${weekday(entry.weekday)} ${span(entry)}`).join(', ') })}
                </p>
              )}
              {upcoming.length > 0 && (
                <details data-people-motion>
                  <summary className="inline-flex min-h-11 cursor-pointer touch-manipulation items-center rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
                    {ta('exceptionsCount', exceptionCount(upcomingRows))}
                  </summary>
                  <ul className="text-sm leading-6">
                    {upcoming.map((row) => (
                      <li key={row.id}>
                        {ta('exceptionLine', {
                          date: row.lastDate === row.exceptionDate ? exceptionDay(row.exceptionDate)
                            : ta('exceptionRange', { from: exceptionDay(row.exceptionDate), to: exceptionDay(row.lastDate) }),
                          what: row.startTime && row.endTime
                            ? ta(row.isAvailable ? 'onlyWindow' : 'offWindow', { start: row.startTime, end: row.endTime })
                            : ta(row.isAvailable ? 'availableDay' : 'offDay'),
                        })}
                        {row.kind === 'soft' && ` ${ta('preferenceSuffix')}`}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </Section>
      )}

      {employee && !employee.erasedAt && !('unavailable' in pairingRead) && !('denied' in pairingRead) && (
        <Section id="person-pairing" title={tp('title')}>
          {'ok' in pairingRead && employees ? <EmployeePairing employeeId={employeeId} initial={pairingRead.ok.pairing}
            colleagues={employees.filter((p) => p.id !== employeeId).map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}`, erased: !!p.erasedAt }))} />
            : <LoadError message={tp('loadError')} reload={t('reload')} path={path} />}
        </Section>
      )}

      </div>
      <div className="min-w-0">
      <Section id="person-access" title={t('accessTitle')}>
        {!employee ? <LoadError message={t('loadError')} reload={t('reload')} path={path} /> : (
          <>
            {employee.erasedAt
              ? <p className={mutedClass}>{t('accessErased')}</p>
              : (
                <>
                  {/* Someone who has left signs in here no more, and has no level to change (ADR 0061). */}
                  {!employee.hasLeft && <EmployeeInviteAction employeeId={employee.id} email={employee.email} invitation={employee.invitation} timeZone={timeZone} />}
                  {owner
                    ? locations && !employee.leftOn && <ManagerAssignment manager={manager} locations={locations} />
                    : <p className={`${mutedClass} mt-2`}>{employee.access ? tm('level', { level: tm(employee.access) }) : tm('noLogin')}</p>}
                  {pin && (
                    <div className="mt-6 border-t border-zinc-200 pt-6 dark:border-zinc-800">
                      <h3 className="text-base font-medium">{tk('pinTitleOwner')}</h3>
                      <div className="mt-3"><KioskPinForm endpoint={`/api/owner/employees/${encodeURIComponent(employeeId)}/kiosk-pin`} set={pin.set} help="pinOwnerHelp" /></div>
                    </div>
                  )}
                </>
              )}
            {/* Kept after an erasure too: the record stays, under the erased name (§2.5). */}
            {owner && (history && 'changes' in history
              ? <AccessHistory changes={history.changes} locations={locations} timeZone={timeZone} />
              : <LoadError message={tm('historyLoadError')} reload={t('reload')} path={path} />)}
          </>
        )}
      </Section>
      {employee && !employee.erasedAt && (owner || !employee.access || employee.access === 'employee') && (
        <Section id="person-leaving" title={td('title')}>
          {employee.access === 'owner'
            ? <p className={mutedClass}>{td('ownerNote')}</p>
            : <LeavingForm employeeId={employee.id} name={name} leftOn={employee.leftOn} hasLeft={employee.hasLeft} />}
        </Section>
      )}
      {employee && !employee.erasedAt && <EmployeeNotificationSummary request={request} employeeId={employeeId} />}
      </div>
      </div>
    </main>
  );
}
