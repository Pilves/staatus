import { useTranslations } from 'next-intl';
import { ShellNav } from '@/components/shell/nav';
import type { PageRole } from '@/lib/auth/page-access';
import { OwnerMobileNav } from './owner-mobile-nav';

// `ownerOnly` is presentation: the page and the operation behind it refuse a
// manager on their own. Linking somewhere that answers AccessDenied is the
// thing to avoid. People is shown to managers too: its pages and operations
// scope a location manager to their own locations.
//
// Overview is optional at `/manager` for both roles, scoped by
// `tenantStaffAccess`. The owner enables it under General settings.
//
// Module links follow the same local entitlements as their server operations.
const items = [
  { href: '/manager', key: 'overview', ownerOnly: false, module: 'scheduling', also: [] },
  { href: '/owner/periods', key: 'schedule', ownerOnly: false, module: 'scheduling', also: [] },
  { href: '/owner/payroll', key: 'payroll', ownerOnly: true, module: 'scheduling', also: [] },
  { href: '/owner/employees', key: 'people', ownerOnly: false, module: null, also: [] },
  { href: '/owner/messages', key: 'messages', ownerOnly: false, module: 'scheduling', also: [] },
  { href: '/owner/attendance', key: 'attendance', ownerOnly: false, module: 'attendance', also: [] },
  { href: '/owner/tasks', key: 'tasks', ownerOnly: false, module: 'tasks', also: [] },
  { href: '/owner/setup', key: 'settings', ownerOnly: true, module: null, also: ['/owner/locations', '/owner/billing'] },
] as const;

export type OwnerNavItem = { href: string; key: typeof items[number]['key'] | 'myShifts'; also?: readonly string[] };

export function OwnerNav({ role, scheduling = false, attendance = false, tasks = false, myShifts = false, overviewEnabled = false, assistant = false }: {
  role: PageRole;
  /** Owner-enabled business preference, off by default. */
  overviewEnabled?: boolean;
  attendance?: boolean;
  tasks?: boolean;
  scheduling?: boolean;
  /** An owner or location manager with an employee record of their own (the caller checks). */
  myShifts?: boolean;
  assistant?: boolean;
}) {
  const t = useTranslations('OwnerNav');
  const visible = items.filter((item) => (role === 'owner' || !item.ownerOnly)
    && (item.key !== 'overview' || overviewEnabled)
    && (item.module !== 'scheduling' || scheduling)
    && (item.module !== 'attendance' || attendance)
    && (item.module !== 'tasks' || tasks));

  const mobileItems: OwnerNavItem[] = [...visible, ...(myShifts ? [{ href: '/employee', key: 'myShifts' as const }] : [])];
  return <>
    <div className="hidden sm:block">
    <ShellNav
      label={t('label')}
      items={[
        ...visible.map((item) => ({ href: item.href, label: t(item.key), also: item.also })),
        ...(myShifts ? [{ href: '/employee', label: t('myShifts'), otherInterface: true }] : []),
      ]}
    />
    </div>
    <OwnerMobileNav items={mobileItems} assistant={assistant} />
  </>;
}
