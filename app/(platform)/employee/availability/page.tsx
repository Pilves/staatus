import EmployeePage from '@/modules/scheduling/pages/employee/availability/page';
import { requireEmployeeWelcome } from '@/lib/notifications/welcome-page';
export { generateMetadata } from '@/modules/scheduling/pages/employee/availability/page';

export default async function Page() {
  await requireEmployeeWelcome();
  return <EmployeePage />;
}
