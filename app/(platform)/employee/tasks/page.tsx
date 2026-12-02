import EmployeePage from '@/modules/tasks/pages/employee/tasks/page';
import { requireEmployeeWelcome } from '@/lib/notifications/welcome-page';
export { generateMetadata } from '@/modules/tasks/pages/employee/tasks/page';

export default async function Page() {
  await requireEmployeeWelcome();
  return <EmployeePage />;
}
