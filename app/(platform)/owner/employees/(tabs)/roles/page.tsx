import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { LoadError } from '@/components/kit/load-error';
import { Panel } from '@/components/kit/panel';
import { RoleForm } from '@/components/people/role-form';
import { RowMenu } from '@/components/settings/row-menu';
import { Block, Row, linkClass, mutedClass } from '@/components/settings/section';
import { requirePageAccess } from '@/lib/auth/page-access';
import { pageRead } from '@/lib/http/page-read';
import { listEmployees } from '@/lib/people/employees';
import { listLocations } from '@/lib/people/locations';
import { listRoles } from '@/lib/people/roles';
import { listRoleRates } from '@/modules/scheduling/server/payroll/pay-terms';
import { CertificationForm } from '@/modules/scheduling/components/owner/certification-form';
import { countCertificationHolders, listCertifications } from '@/modules/scheduling/server/certifications';
import { CalendarRoleOrder } from '@/modules/scheduling/components/schedule/calendar-role-order';

export async function generateMetadata() {
  const t = await getTranslations('OwnerEmployees');
  return { title: t('rolesPageTitle') };
}

const path = '/owner/employees/roles';

/**
 * What people are scheduled as: roles, and with Scheduling the certifications
 * a role can require. Moved here from Settings; `?role=`, `?certification=` and
 * `?add=role|certification` open the same panels they did there.
 */
export default async function OwnerRolesPage() {
  if (!await requirePageAccess(['owner'])) return <AccessDenied ownerOnly />;
  const t = await getTranslations('OwnerSetup');
  const settings = await getTranslations('Settings');
  const people = await getTranslations('OwnerEmployees');
  const request = await pageRequest();
  const settled = await Promise.allSettled([
    listRoles(request), listEmployees(request), listCertifications(request), listRoleRates(request), countCertificationHolders(request), listLocations(request),
  ]);
  const [roleRead, employeeRead, certificationRead] = [pageRead(settled[0]), pageRead(settled[1]), pageRead(settled[2], { optionalModule: true })];
  if ([roleRead, employeeRead, certificationRead].some((read) => 'denied' in read)) return <AccessDenied />;
  const roles = 'ok' in roleRead ? roleRead.ok.roles : null;
  const employees = 'ok' in employeeRead ? employeeRead.ok.employees : null;
  const certifications = 'ok' in certificationRead ? certificationRead.ok.certifications : null;
  // Owner-only pay data (ADR 0038); when the read fails the role form leaves the stored rate alone.
  const roleRates = settled[3].status === 'fulfilled' && 'rates' in settled[3].value ? settled[3].value : null;
  // A failed count leaves the fact out rather than printing zero as the truth.
  const holders = settled[4].status === 'fulfilled' && 'counts' in settled[4].value ? settled[4].value.counts : null;
  // Where each role is worked; with one location (or a failed read) there is nothing to say.
  const locations = settled[5].status === 'fulfilled' && 'locations' in settled[5].value ? settled[5].value.locations.map(({ id, name }) => ({ id, name })) : [];
  const count = (value: number | undefined) => (value === undefined ? '' : t('peopleCount', { count: value }));
  const where = (locationIds: string[]) => (locations.length < 2 ? ''
    : locationIds.length === 0 ? t('allLocations')
      : locations.filter((location) => locationIds.includes(location.id)).map((location) => location.name).join(', '));
  const help = (key: string) => ({ label: settings('helpLabel', { topic: settings(`${key}.title`) }), text: settings(`${key}.help`) });

  return (
    <>
      <div className="mt-8 space-y-12">
        <Block id="people-roles" description={settings('roles.description')} help={help('roles')} title={t('roles.title')} action={(
          <><CalendarRoleOrder roles={roles ?? []} /><Panel title={t('addRole')} trigger={t('addRole')} triggerClassName={linkClass} param="add" paramValue="role">
            <RoleForm locations={locations} today={roleRates?.today} />
          </Panel></>
        )}>
          {!roles ? <LoadError message={t('loadError')} reload={t('reload')} path={path} />
            : roles.length === 0 ? <p className={mutedClass}>{t('rolesNone')}</p> : (
              <ul>
                {roles.map((role) => {
                  // listEmployees supplies the same surname/first-name order as Everyone.
                  const members = employees?.filter((employee) => !employee.erasedAt && employee.roleIds.includes(role.id));
                  return (
                    <Row key={role.id} name={role.name} facts={(
                      <>
                        {where(role.locationIds)}
                        {members && (members.length === 0 ? <span className="block">{count(0)}</span> : (
                          <details>
                            <summary className="min-h-11 cursor-pointer content-center font-medium underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">{count(members.length)}</summary>
                            <span className="flex flex-wrap gap-x-4">
                              {members.map((employee) => (
                                <Link key={employee.id} href={`/owner/employees/${employee.id}`} className={linkClass}>
                                  {people('fullName', { firstName: employee.firstName, lastName: employee.lastName })}
                                </Link>
                              ))}
                            </span>
                          </details>
                        ))}
                      </>
                    )}>
                      <Link href={`?role=${role.id}`} className={linkClass}>{t('edit')}</Link>
                      <RowMenu name={role.name} removeEndpoint={`/api/owner/roles/${role.id}`} />
                      <Panel title={role.name} param="role" paramValue={role.id}>
                        <RoleForm role={{ ...role, ...roleRates?.rates[role.id] }} locations={locations} today={roleRates?.today} />
                      </Panel>
                    </Row>
                  );
                })}
              </ul>
            )}
        </Block>

        {!('unavailable' in certificationRead) && (
          <Block id="people-certifications" description={settings('certifications.description')} help={help('certifications')} title={t('certifications')} action={(
            <Panel title={t('addCertification')} trigger={t('addCertification')} triggerClassName={linkClass} param="add" paramValue="certification">
              <CertificationForm />
            </Panel>
          )}>
            {!certifications ? <LoadError message={t('loadError')} reload={t('reload')} path={path} />
              : certifications.length === 0 ? <p className={mutedClass}>{t('certificationsNone')}</p> : (
                <ul>
                  {certifications.map((certification) => (
                    <Row key={certification.id} name={certification.name} facts={count(holders ? holders[certification.id] ?? 0 : undefined)}>
                      <Link href={`?certification=${certification.id}`} className={linkClass}>{t('edit')}</Link>
                      <RowMenu name={certification.name} removeEndpoint={`/api/owner/certifications/${certification.id}`} />
                      <Panel title={certification.name} param="certification" paramValue={certification.id}>
                        <CertificationForm certification={certification} />
                      </Panel>
                    </Row>
                  ))}
                </ul>
              )}
          </Block>
        )}
      </div>
    </>
  );
}
