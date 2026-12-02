import type { ComponentProps } from 'react';
import EmployeePage from '@/modules/tasks/pages/employee/tasks/[taskId]/page';
import { requireEmployeeWelcome } from '@/lib/notifications/welcome-page';
export { generateMetadata } from '@/modules/tasks/pages/employee/tasks/[taskId]/page';

export default async function Page(props: ComponentProps<typeof EmployeePage>) {
  await requireEmployeeWelcome();
  return <EmployeePage {...props} />;
}
