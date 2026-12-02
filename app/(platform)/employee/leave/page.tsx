import EmployeePage from '@/modules/scheduling/pages/employee/leave/page';
import { requireEmployeeWelcome } from '@/lib/notifications/welcome-page';
export { generateMetadata } from '@/modules/scheduling/pages/employee/leave/page';

export default async function Page() {
  await requireEmployeeWelcome();
  return <EmployeePage />;
}
