import type { ComponentProps } from 'react';
import EmployeePage from '@/modules/scheduling/pages/employee/calendar/page';
import { requireEmployeeWelcome } from '@/lib/notifications/welcome-page';
export { generateMetadata } from '@/modules/scheduling/pages/employee/calendar/page';

export default async function Page(props: ComponentProps<typeof EmployeePage>) {
  await requireEmployeeWelcome();
  return <EmployeePage {...props} />;
}
