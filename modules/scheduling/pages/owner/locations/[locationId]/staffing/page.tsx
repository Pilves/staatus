import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ArrowLeft, CalendarBlank, Plus } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { Panel } from '@/components/kit/panel';
import { buttonClass } from '@/components/kit/form-kit';
import { LoadError } from '@/components/kit/load-error';
import { StaffingWeek, staffingRows } from '@/modules/scheduling/components/owner/staffing-coverage';
import { AddWindowForm, EditTargetForm, EditWindowForm } from '@/modules/scheduling/components/owner/staffing-form';
import { pageRead } from '@/lib/http/page-read';
import { uuidPattern } from '@/lib/people/input';
import { listRoles } from '@/lib/people/roles';
import { tenantStaffAccess, inLocationScope } from '@/lib/auth/tenant-access';
import { listStaffingTargets } from '@/modules/scheduling/server/staffing';
import { ownerAccess } from '@/modules/scheduling/server/access';
import { getOwnerSetup } from '@/modules/scheduling/server/setup';
import { SetupContinue } from '@/modules/scheduling/components/owner/setup-continue';
import { listStaffingDayChanges } from '@/modules/scheduling/server/staffing-day-read';
import { StaffingDayChanges } from '@/modules/scheduling/components/owner/staffing-day-changes';

export async function generateMetadata({ params }: { params: Promise<{ locationId: string }> }) {
  // A malformed id 404s in the page; failing here first keeps this title off that response.
  if (!uuidPattern.test((await params).locationId)) notFound();
  const t = await getTranslations('OwnerStaffing');
  return { title: t('pageTitle') };
}

export default async function OwnerStaffingPage({ params, searchParams }: { params: Promise<{ locationId: string }>; searchParams?: Promise<{ from?: string | string[]; dayPage?: string | string[]; window?: string | string[]; addDay?: string | string[] }> }) {
  const t = await getTranslations('OwnerStaffing');
  const nav = await getTranslations('OwnerNav');
  const { locationId } = await params;
  const search = await searchParams;
  const requestedPage = typeof search?.dayPage === 'string' ? Number(search.dayPage) : 1;
  const dayPage = Number.isSafeInteger(requestedPage) && requestedPage >= 1 && requestedPage <= 10_000 ? requestedPage : 1;
  const request = await pageRequest();
  const settled = await Promise.allSettled([listStaffingTargets(request, locationId), listRoles(request), ownerAccess(request), listStaffingDayChanges(request, locationId, dayPage)]);
  const staffingRead = pageRead(settled[0], { moduleId: 'scheduling' });
  const roleRead = pageRead(settled[1]);
  const dayRead = pageRead(settled[3], { moduleId: 'scheduling' });
  if ([staffingRead, roleRead, dayRead].some((read) => 'denied' in read)) {
    const staff = await tenantStaffAccess(request);
    if (!('error' in staff) && staff.role === 'location_manager' && !inLocationScope(staff, locationId)) return <p>{t('askOwner')}</p>;
    return <AccessDenied />;
  }
  const staffing = 'ok' in staffingRead ? staffingRead.ok.staffing : null;
  const roles = 'ok' in roleRead ? roleRead.ok.roles.map(({ id, name }) => ({ id, name })) : null;
  // A new window is for a role worked here; existing targets keep their names whatever the role's locations.
  const rolesHere = 'ok' in roleRead
    ? roleRead.ok.roles.filter((role) => role.locationIds.length === 0 || role.locationIds.includes(locationId)).map(({ id, name }) => ({ id, name }))
    : null;
  const path = `/owner/locations/${encodeURIComponent(locationId)}/staffing`;
  // Settings, where an owner comes from, is not a nav tab, so the way back is a link; a manager has no Settings.
  const owner = settled[2].status === 'fulfilled' && !('error' in settled[2].value);
  // Arrived from the setup checklist: once a target is saved, the box leads back.
  const setupRead = owner && search?.from === 'setup' ? await getOwnerSetup(request).catch(() => null) : null;
  const setup = setupRead && 'setup' in setupRead && setupRead.setup.staffingTargets > 0 ? setupRead.setup : null;
  const roleName = (roleId: string) => roles?.find((role) => role.id === roleId)?.name ?? t('unknownRoleName');
  const uncovered = staffing ? [1, 2, 3, 4, 5, 6, 7].filter(day => !staffing.targets.some(target => target.effectiveFrom === null && target.weekday === day)).length : 0;

  return (
    <main>
      {owner && <Link href="/owner/setup?section=locations" aria-label={t('backToLocations')} title={t('backToLocations')} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"><ArrowLeft size={20} {...icon} /></Link>}
      <div className="mt-2 flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="text-3xl font-medium [overflow-wrap:anywhere]">
            {staffing ? t('titleFor', { location: staffing.name }) : t('title')}
          </h1>
          {uncovered > 0 && <span title={t('coverageGaps', { count: uncovered })} className="flex-none rounded-full bg-amber-100 px-2 py-0.5 text-sm font-medium tabular-nums text-amber-950 dark:bg-amber-950 dark:text-amber-100">
            <span aria-hidden>{uncovered}</span><span className="sr-only">{t('coverageGaps', { count: uncovered })}</span>
          </span>}
        </div>
        {staffing && <div className="flex flex-wrap items-center gap-2">
          <Link href={`/owner/periods?venue=${encodeURIComponent(staffing.id)}`} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-zinc-500 px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"><CalendarBlank size={18} {...icon} />{nav('schedule')}</Link>
          {rolesHere && rolesHere.length > 0 && (
          // `?add=1` is the panel's state, so Back closes it and a link can open it.
          <Panel title={t('addTitle')} trigger={<><Plus size={18} {...icon} />{t('addWindow')}</>} triggerClassName={`${buttonClass} inline-flex items-center gap-2`} param="add">
            <AddWindowForm locationId={staffing.id} roles={rolesHere} />
          </Panel>
          )}
        </div>}
      </div>
      {setup && <SetupContinue setup={setup} className="mt-6" />}
      {roles && roles.length > 0 && rolesHere?.length === 0 && <p className="mt-6 text-sm">{t('noRolesHere')} {owner ? <Link href="/owner/employees/roles" className="underline decoration-accent underline-offset-4">{t('manageRoles')}</Link> : t('askOwner')}</p>}
      {'ok' in dayRead ? <StaffingDayChanges venue={locationId} changes={dayRead.ok.changes} page={dayRead.ok.page} hasNext={dayRead.ok.hasNext} />
        : <LoadError message={t('loadError')} reload={t('reload')} path={path} />}

      {!staffing || !roles
        ? <LoadError message={t('loadError')} reload={t('reload')} path={path} />
        : roles.length === 0
          ? <p className="mt-8 text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('noRoles')} {owner ? <Link href="/owner/employees/roles?add=role" className="underline decoration-accent underline-offset-4">{t('addRole')}</Link> : t('askOwner')}</p>
          : (
            <>
              <StaffingWeek targets={staffing.targets} roles={roles} editableRoleIds={rolesHere?.map(role => role.id) ?? []} />
              {/* One panel per row, opened by its row header's `?window=<id>`. */}
              {staffingRows(staffing.targets).map((row) => (
                <Panel
                  key={row.id}
                  param="window"
                  paramValue={row.id}
                  title={t('windowTitle', { role: roleName(row.roleId), start: row.startTime, end: row.endTime })}
                >
                  <EditWindowForm locationId={staffing.id} targets={[...row.days.values()]} addDay={search?.window === row.id && typeof search.addDay === 'string' ? Number(search.addDay) : undefined} />
                </Panel>
              ))}
              {/* One panel per target, opened by its cell's `?edit=<id>`; each
                  mounts its form only while open. */}
              {staffing.targets.map((target) => (
                <Panel
                  key={target.id}
                  param="edit"
                  paramValue={target.id}
                  title={t('editTitle', {
                    role: roleName(target.roleId), day: t(`weekday${target.weekday}`), start: target.startTime, end: target.endTime,
                  })}
                >
                  <EditTargetForm locationId={staffing.id} target={target} />
                </Panel>
              ))}
            </>
          )}
    </main>
  );
}
