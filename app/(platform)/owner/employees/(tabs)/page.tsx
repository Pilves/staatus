import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { AccessHolderMenu } from '@/components/people/access-holder-menu';
import { AddPersonPanel } from '@/components/people/add-person-panel';
import { ImportPeoplePanel } from '@/components/people/import-people-panel';
import { JoinLinkPanel, type JoinLinkView } from '@/components/people/join-link-panel';
import { JoinRequestActions } from '@/components/people/join-request-actions';
import { PersonMenu } from '@/components/people/person-menu';
import { LoadError } from '@/components/kit/load-error';
import { Menu } from '@/components/kit/menu';
import { PeopleFilters } from '@/components/people/people-filters';
import { PeopleSearchList } from '@/components/people/people-search-list';
import { dayFormat, formatDay, formatMoment } from '@/lib/i18n/dates';
import { pageRead } from '@/lib/http/page-read';
import { requirePageAccess } from '@/lib/auth/page-access';
import { listEmployees } from '@/lib/people/employees';
import { JOIN_REQUEST_DAYS, listJoinRequests, readJoinLink } from '@/lib/people/join-link';
import { listLocations } from '@/lib/people/locations';
import { listAccessWithoutPerson } from '@/lib/people/managers';
import { cantSignIn, filterPeople, peopleStatuses, searchText, signIn } from '@/lib/people/people-filter';
import { listRoles } from '@/lib/people/roles';
import { SetupContinue } from '@/modules/scheduling/components/owner/setup-continue';
import { getOwnerSetup } from '@/modules/scheduling/server/setup';
import { getRequestTimeZone } from '@/lib/tenant/context';

export async function generateMetadata() {
  const t = await getTranslations('OwnerEmployees');
  return { title: t('pageTitle') };
}

const mutedClass = 'text-zinc-600 dark:text-zinc-400';
const statusTextClass = {
  'signs-in': 'text-zinc-700 dark:text-zinc-300',
  expired: 'text-amber-800 dark:text-amber-300',
  invited: mutedClass, 'not-invited': mutedClass, 'no-email': mutedClass, erased: mutedClass, left: mutedClass,
} as const;
const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';
const moreClass = 'inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center rounded-md border border-zinc-500 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

/**
 * The import template: the headers in the owner's language, one
 * example row using this business's own names, and the separator Excel
 * expects there — `;` in Estonian, where `,` is the decimal mark. The BOM
 * keeps Excel from reading the UTF-8 as a legacy code page.
 */
function templateHref(headers: string, separator: string, example: string[]) {
  const cell = (value: string) => (/[";,\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
  const text = [headers.split('|'), example].map((row) => row.map(cell).join(separator)).join('\r\n');
  return `data:text/csv;charset=utf-8,${encodeURIComponent(`﻿${text}\r\n`)}`;
}

/**
 * People: one read-only row per person and "Add person",
 * which opens the panel at `?add=1` (D5). `?q=`, `?role=`, `?location=` and
 * `?status=` filter the list; `?status=cant` is where the "can't sign in yet"
 * line lands.
 */
export default async function OwnerEmployeesPage({ searchParams }: { searchParams: Promise<Partial<Record<'q' | 'role' | 'location' | 'status' | 'from', string | string[]>>> }) {
  const page = await requirePageAccess(['owner', 'location_manager']);
  if (!page) return <AccessDenied />;
  const t = await getTranslations('OwnerEmployees');
  const tm = await getTranslations('OwnerManagers');
  const locale = await getLocale();
  const request = await pageRequest();
  const query = await searchParams;
  const owner = page.role === 'owner';
  // No read below needs another's answer, so they go out together:
  // one database round instead of five.
  const [settled, holderRead, linkRead, waitingRead, setupRead] = await Promise.all([
    Promise.allSettled([listEmployees(request), listLocations(request), listRoles(request)]),
    // Logins People cannot list, the owner's to see and end; a failed read leaves the section out.
    owner ? listAccessWithoutPerson(request).catch(() => null) : null,
    // Invite by link and the people waiting on it are the owner's (ADR 0060); a failed read leaves them out.
    owner ? readJoinLink(request).catch(() => null) : null,
    owner ? listJoinRequests(request).catch(() => null) : null,
    // Arrived from the setup checklist: once someone can be scheduled, the box
    // leads back. Add person stays open after a save (D5), so it shows on close.
    query.from === 'setup' ? getOwnerSetup(request).catch(() => null) : null,
  ]);
  const holders = holderRead && 'holders' in holderRead ? holderRead.holders : [];
  const waiting = waitingRead && 'requests' in waitingRead ? waitingRead.requests : [];
  const zone = linkRead || waiting.length > 0 ? await getRequestTimeZone() : undefined;
  const tj = await getTranslations('JoinLink');
  const joinLink: JoinLinkView = linkRead && 'link' in linkRead && linkRead.link && zone
    ? { until: formatMoment(locale, new Date(linkRead.link.expiresAt), zone), expired: linkRead.link.expired }
    : null;
  const employeeRead = pageRead(settled[0]);
  const locationRead = pageRead(settled[1]);
  const roleRead = pageRead(settled[2]);
  if ([employeeRead, locationRead, roleRead].some((read) => 'denied' in read)) return <AccessDenied />;
  const employees = 'ok' in employeeRead ? employeeRead.ok.employees : null;
  const locations = 'ok' in locationRead ? locationRead.ok.locations : null;
  const roles = 'ok' in roleRead ? roleRead.ok.roles : null;
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) || undefined;
  // The search narrows these in the browser, so typing in it renders nothing here.
  const filter = { role: one(query.role), location: one(query.location), status: one(query.status) };
  const filtered = Object.values(filter).some(Boolean);
  const setup = setupRead && 'setup' in setupRead && setupRead.setup.schedulableEmployees > 0 ? setupRead.setup : null;
  const outside = employees?.filter(cantSignIn) ?? [];
  const shown = employees && filterPeople(employees, filter);
  const namesOf = (options: { id: string; name: string }[] | null, ids: string[]) =>
    (options ?? []).filter((option) => ids.includes(option.id)).map((option) => option.name).join(', ');
  // A phone shows one primary action; the others open their panels from ⋯ through the panels' own URL state.
  const panelHref = (param: string) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) for (const part of [value ?? []].flat()) next.append(key, part);
    next.set(param, '1');
    return `/owner/employees?${next}`;
  };
  const more = [
    ...(roles && roles.length > 0 ? [{ label: t('import'), href: panelHref('import') }] : []),
    ...(linkRead && 'link' in linkRead ? [{ label: tj('open'), href: panelHref('join') }] : []),
  ];
  const notice = outside.length > 0 && (
    <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 text-sm leading-5 lg:flex-none">
      {filter.status === 'cant' ? (
        <>
          <span>{t('cantSignIn', { count: outside.length })}</span>
          <Link href="/owner/employees" className={linkClass}>{t('showEveryone')}</Link>
        </>
      ) : (
        <Link href="/owner/employees?status=cant" className={linkClass}>{t('cantSignInLink', { count: outside.length })}</Link>
      )}
    </p>
  );

  return (
    <>
      {/* The toolbar line: the sign-in notice and the page's actions, on the title line from 1024px. */}
      {(notice || (locations && roles && employees)) && (
        <div className="mt-4 flex items-center justify-end gap-3 lg:absolute lg:-top-1 lg:right-0 lg:mt-0">
          {notice}
          {locations && roles && employees && <>
          {more.length > 0 && <div className="sm:hidden"><Menu label={t('moreActions')} items={more} triggerClassName={moreClass} /></div>}
          {/* A manager's import and export carry no pay columns. */}
          {roles.length > 0 && (
            <ImportPeoplePanel
              owner={page.role === 'owner'}
              exportHref="/api/owner/employees/export.xlsx"
              templateName={t('importTemplateName')}
              templateHref={templateHref(t('importTemplateHeaders'), locale === 'et' ? ';' : ',',
                ['Mari', 'Tamm', 'mari.tamm@example.com', roles[0].name, locations[0]?.name ?? '', '40'])}
            />
          )}
          {linkRead && 'link' in linkRead && <JoinLinkPanel link={joinLink} />}
          {/* Its own box, so the button keeps its width beside the notice instead of filling the row. */}
          <div className="shrink-0">
            <AddPersonPanel
              roles={roles}
              locations={locations}
              roster={employees.map((employee) => ({
                name: `${employee.firstName} ${employee.lastName}`.toLowerCase(),
                email: employee.email?.toLowerCase() ?? null,
              }))}
            />
          </div>
          </>}
        </div>
      )}
      {setup && <SetupContinue setup={setup} className="mt-6" />}
      {(!locations || !roles) && <LoadError message={t('optionsError')} reload={t('reload')} path="/owner/employees" />}
      {waiting.length > 0 && zone && (
        <section aria-labelledby="join-requests" className="mt-8">
          <h2 id="join-requests" className="text-lg font-medium">{tj('waitingTitle')}</h2>
          <p className={`mt-1 max-w-prose text-sm leading-6 ${mutedClass}`}>{tj('waitingHelp', { days: JOIN_REQUEST_DAYS })}</p>
          <ul aria-labelledby="join-requests" className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
            {waiting.map((asked) => {
              const name = t('fullName', { firstName: asked.firstName, lastName: asked.lastName });
              const day = dayFormat(locale, { day: 'numeric', month: 'short', timeZone: zone }).format(new Date(asked.createdAt));
              return (
                <li key={asked.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="py-1 text-base font-medium [overflow-wrap:anywhere]">{name}</p>
                    <p className={`text-[0.8125rem] leading-5 [overflow-wrap:anywhere] ${mutedClass}`}>{tj('asked', { email: asked.email, date: day })}</p>
                  </div>
                  <JoinRequestActions request={{ id: asked.id, name, email: asked.email }} roles={roles ?? []} locations={locations ?? []} />
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {employees && employees.length > 0 && <PeopleFilters roles={roles ?? []} locations={locations ?? []} />}

      {!shown ? <LoadError message={t('loadError')} reload={t('reload')} path="/owner/employees" /> : (
          <PeopleSearchList label={t('title')} empty={t(filtered ? 'noMatches' : 'empty')} noMatches={t('noMatches')} rows={shown.map((employee) => {
              const status = signIn(employee);
              const where = (locations?.length ?? 0) > 1 ? namesOf(locations, employee.locationIds) : '';
              // An erased profile is kept for history only (§2.5): no roles or places to show.
              // A leaving date still to come is said here; once it arrives the row waits under Left (ADR 0061).
              const leaving = employee.leftOn && !employee.hasLeft
                ? t('leavesOn', { date: formatDay(locale, employee.leftOn) })
                : '';
              const detail = employee.erasedAt ? '' : [namesOf(roles, employee.roleIds), where, leaving].filter(Boolean).join(' · ');
              const name = employee.erasedAt ? t('erasedName') : t('fullName', { firstName: employee.firstName, lastName: employee.lastName });
              const initials = employee.erasedAt ? '' : `${employee.firstName[0] ?? ''}${employee.lastName[0] ?? ''}`.toUpperCase();
              return { id: employee.id, text: searchText(employee), row: (
                // One line of facts, cut short; the person page has the full details, so a row stays
                // one line beside its status and ⋯ on a phone, and name and facts share a line on a wide screen.
                <li className="flex flex-wrap items-center gap-x-3 py-1.5">
                  <span aria-hidden className={`inline-flex size-10 shrink-0 items-center justify-center rounded-full text-sm font-medium ${employee.erasedAt ? 'bg-zinc-200 dark:bg-zinc-800' : 'bg-accent/15 text-zinc-700 dark:text-zinc-300'}`}>{initials}</span>
                  <div className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-3">
                    <Link href={`/owner/employees/${employee.id}`} className="inline-flex min-h-11 max-w-full touch-manipulation items-center rounded-md py-1 text-base font-medium underline decoration-accent underline-offset-4 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent sm:shrink-0">
                      {name}
                    </Link>
                    {detail && <p className="truncate text-[0.8125rem] leading-5 text-zinc-600 dark:text-zinc-400">{detail}</p>}
                  </div>
                  {/* The word is the status (§4.3); the colour makes a lapsed invitation findable down a long list.
                      Someone who signs in shows their access level instead: it says they sign in, and as what. */}
                  <span className={`text-sm ${statusTextClass[status.status]}`}>
                    {status.status === 'signs-in' && employee.access ? tm(employee.access) : t(peopleStatuses[status.status])}
                  </span>
                  {!employee.erasedAt && (
                    <PersonMenu employeeId={employee.id} name={name} invite={status.invite ? (employee.invitation.status === 'expired' ? 'inviteAgain' : 'invite') : null} />
                  )}
                </li>
              ) };
            })} />
        )}

      {holders.length > 0 && (
        <section aria-labelledby="access-holders" className="mt-10">
          <h2 id="access-holders" className="text-lg font-medium">{tm('withoutPersonTitle')}</h2>
          <p className={`mt-1 max-w-prose text-sm leading-6 ${mutedClass}`}>{tm('withoutPersonHelp')}</p>
          <ul aria-labelledby="access-holders" className="mt-4 divide-y divide-zinc-300 dark:divide-zinc-700">
            {holders.map((holder) => (
              <li key={holder.userId} className="flex flex-wrap items-center gap-x-3 py-2">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="py-1 text-base font-medium [overflow-wrap:anywhere]">{holder.email}</p>
                  {holder.locationIds.length > 0 && <p className={`text-[0.8125rem] leading-5 [overflow-wrap:anywhere] ${mutedClass}`}>{namesOf(locations, holder.locationIds)}</p>}
                </div>
                <span className={`text-sm ${mutedClass}`}>{tm(holder.role)}</span>
                <AccessHolderMenu userId={holder.userId} email={holder.email} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
