import EmployeePage from '@/modules/attendance/pages/employee/attendance/page';
import { requireEmployeeWelcome } from '@/lib/notifications/welcome-page';
export { generateMetadata } from '@/modules/attendance/pages/employee/attendance/page';

export default async function Page() {
  await requireEmployeeWelcome();
  return <EmployeePage />;
}
