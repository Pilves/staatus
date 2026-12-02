import { pageRequest } from '@/lib/auth/page-request';
import { redirect } from 'next/navigation';
import { employeeAccess } from '@/lib/auth/employee-access';
import { welcomeDue } from './settings';

/** Run in pages, never the shared layout: welcome must render without inheriting a redirect. */
export async function requireEmployeeWelcome() {
  const employee = await employeeAccess(await pageRequest());
  if (!('error' in employee) && await welcomeDue(employee.userId).catch(() => false)) {
    redirect('/employee/welcome');
  }
}
