import { pageRequest } from '@/lib/auth/page-request';
import { getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { LoadError } from '@/components/kit/load-error';
import { PeopleTable } from '@/components/people/people-table';
import { requirePageAccess } from '@/lib/auth/page-access';
import { pageRead } from '@/lib/http/page-read';
import { exportEmployees } from '@/lib/people/import';
import { listLocations } from '@/lib/people/locations';
import { listRoles } from '@/lib/people/roles';
import { importPayTerms } from '@/modules/scheduling/server/payroll/import-pay-terms';

export async function generateMetadata() {
  const t = await getTranslations('PeopleTable');
  return { title: t('pageTitle') };
}

/**
 * Everyone as an editable table; erased people are left out because
 * their record is closed. The rows are the export's, so the grid and
 * "Download everyone" never differ on a column, pay included. A location
 * manager gets the people at their locations without the pay columns, and
 * saves through the same import, which refuses pay from them.
 */
export default async function PeopleTablePage() {
  const page = await requirePageAccess(['owner', 'location_manager']);
  if (!page) return <AccessDenied />;
  const owner = page.role === 'owner';
  const people = await getTranslations('OwnerEmployees');
  const request = await pageRequest();
  const columns = people('importExportHeaders').split('|');
  const settled = await Promise.allSettled([exportEmployees(request, columns, importPayTerms), listRoles(request), listLocations(request)]);
  const [employeeRead, roleRead, locationRead] = [pageRead(settled[0]), pageRead(settled[1]), pageRead(settled[2])];
  if ([employeeRead, roleRead, locationRead].some((read) => 'denied' in read)) return <AccessDenied />;
  // The header row first, then one row per person with the ID last.
  const shownColumns = 'ok' in employeeRead ? employeeRead.ok.rows[0].map(String) : columns;
  const employees = 'ok' in employeeRead ? employeeRead.ok.rows.slice(1) : null;
  const roles = 'ok' in roleRead ? roleRead.ok.roles : null;
  const locations = 'ok' in locationRead ? locationRead.ok.locations : null;

  return (
    <>
      {!employees || !roles || !locations ? (
        <LoadError message={people('optionsError')} reload={people('reload')} path="/owner/employees/table" />
      ) : (
        <>
          <PeopleTable
            owner={owner}
            headers={shownColumns}
            roles={roles.map((role) => role.name)}
            locations={locations.map((location) => location.name)}
            initial={employees.map((row) => ({ id: String(row.at(-1)), cells: row.slice(0, -1).map((cell) => cell?.toString() ?? '') }))}
          />
        </>
      )}
    </>
  );
}
