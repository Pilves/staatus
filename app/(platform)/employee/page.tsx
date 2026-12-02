import type { ComponentProps } from 'react';
import EmployeePage from '@/modules/scheduling/pages/employee/page';
import { requireEmployeeWelcome } from '@/lib/notifications/welcome-page';
import { moduleAvailable } from '@/lib/modules/availability';
import { TasksHomeLine } from '@/modules/tasks/components/employee/home-line';
export { generateMetadata } from '@/modules/scheduling/pages/employee/page';

export default async function Page(props: ComponentProps<typeof EmployeePage>) {
  await requireEmployeeWelcome();
  // Where Tasks is not offered at all, the home does not even ask it.
  return <EmployeePage {...props} tasks={moduleAvailable('tasks') ? <TasksHomeLine /> : null} />;
}
