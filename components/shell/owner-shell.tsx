import { moduleAvailable } from '@/lib/modules/availability';
import type { ReactNode } from 'react';
import { pageRequest } from '@/lib/auth/page-request';
import { ApprovalsBell } from '@/modules/scheduling/components/dashboard/approvals-bell';
import { OwnerNav } from '@/components/shell/owner-nav';
import type { requirePageAccess } from '@/lib/auth/page-access';
import { employeeAccess } from '@/lib/auth/employee-access';
import { Shell } from './shell';
import { readOverviewSettings } from '@/lib/owner/overview';
import { assistantEnabled } from '@/lib/assistant/config';

/**
 * The owner and manager frame: `owner/layout.tsx` and `/manager`, which sits
 * outside that layout but is the same product surface ("Overview").
 */
export async function OwnerShell({
  access,
  compact,
  children,
}: {
  access: NonNullable<Awaited<ReturnType<typeof requirePageAccess>>>;
  compact?: boolean;
  children: ReactNode;
}) {
  const tenant = access.access.kind === 'tenant';
  const scheduling = tenant && moduleAvailable('scheduling');
  const tasks = tenant && moduleAvailable('tasks');
  const attendance = tenant && moduleAvailable('attendance');
  // An owner or manager who also works shifts here reaches them from this nav.
  // The test is the portal's own authority (an employee row linked to this
  // user), so the link shows exactly when `/employee` would let them in.
  const hasEmployee = !('error' in await employeeAccess(await pageRequest()));
  const myShifts = scheduling && hasEmployee;

  const overview = scheduling ? await readOverviewSettings(await pageRequest()).catch(() => null) : null;
  const overviewEnabled = overview !== null && 'overviewEnabled' in overview && overview.overviewEnabled;

  return (
    <Shell ownerMobile bottomBar homeHref="/manager?home=1" showHomeLabel employeeHref={hasEmployee ? (scheduling ? "/employee" : attendance ? "/employee/attendance" : "/employee/notifications") : undefined} bell={scheduling ? <ApprovalsBell /> : undefined} settingsHref={myShifts ? "/employee/preferences" : undefined} width="full" compact={compact} nav={<OwnerNav role={access.role} scheduling={scheduling} overviewEnabled={overviewEnabled} attendance={scheduling || attendance} tasks={tasks} myShifts={myShifts} assistant={assistantEnabled()} />}>
      {children}
    </Shell>
  );
}
