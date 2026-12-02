import { employeeExchangeHref } from '@/lib/http/employee-exchange';
import { pageRequest } from '@/lib/auth/page-request';
import { assistantEnabled } from '@/lib/assistant/config';
import { employeeAccess } from '@/lib/auth/employee-access';
import { readMyPhotoUrl } from '@/lib/people/photo';
import { requirePageAccess } from '@/lib/auth/page-access';
import { moduleAvailable } from '@/lib/modules/availability';
import { readMyToday } from '@/modules/attendance/server/employee-page-read';
import type { ReactNode } from 'react';
import { getLocale, getTranslations } from 'next-intl/server';
import { AirplaneTilt, Bell, CalendarBlank, CalendarDots, House, ListChecks, Monitor, Play, Sparkle, Stop, User, UserCheck, XCircle } from '@phosphor-icons/react/dist/ssr';
import { icon } from '@/components/icon';
import { readMyNotifications } from '@/lib/notifications/inbox-read';
import { ShellNav } from '@/components/shell/nav';
import { QuickActions, type QuickAction } from '@/components/shell/quick-actions';
import { Shell } from '@/components/shell/shell';
import { AccessDenied, NotAnEmployee } from '@/components/auth/workspace-entry';
import { ClientMessages } from '@/components/client-messages';
import { readMySwaps, readOpenShifts } from '@/modules/scheduling/server/employee-page-read';
import { ClockButton } from '@/modules/attendance/components/employee/clock-button';
import { timeFormat } from '@/lib/i18n/dates';

const iconProps = { size: 22, ...icon } as const;

/**
 * One frame for the employee portal: Home, Calendar,
 * Notifications and Me as a bottom bar below 640 px (D1), with the "+" in the
 * middle holding every personal action. Each page still answers its own
 * access, as before; this only decides what the frame shows.
 */
export default async function EmployeeLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('EmployeePortal');
  const n = await getTranslations('EmployeeNotifications');
  const ownerNav = await getTranslations('OwnerNav');
  const ask = await getTranslations('Assistant');
  const clockCopy = await getTranslations('EmployeeAttendance');
  const tasksCopy = await getTranslations('EmployeeTasks');
  const locale = await getLocale();
  const [employee, access] = await Promise.all([employeeAccess(await pageRequest()), requirePageAccess()]);
  const tenant = access?.access.kind === 'tenant';
  const scheduling = tenant && moduleAvailable('scheduling');
  const tasks = tenant && moduleAvailable('tasks');
  // What waits for this person on Swaps & open: a colleague's offer to answer
  // and open shifts nobody has claimed. A failed read only drops a count, and
  // so do the unread notifications, the photo and today's clock read. None of
  // these reads needs another's answer, so they go out together; the page
  // below gets the same inbox, swaps, open shifts and day from the request cache.
  const [photo, swaps, open, inbox, today] = await Promise.allSettled([
    'error' in employee ? null : readMyPhotoUrl(employee.businessId, employee.employeeId),
    readMySwaps(), readOpenShifts(), readMyNotifications(), readMyToday(),
  ]);
  const photoUrl = photo.status === 'fulfilled' ? photo.value : null;
  // Keep a completion action even after the owner switches back to schedule.
  const attendance = today.status === 'fulfilled' && !('error' in today.value);
  const count = (swaps.status === 'fulfilled' && 'incoming' in swaps.value ? swaps.value.incoming.length : 0)
    + (open.status === 'fulfilled' && 'shifts' in open.value ? open.value.shifts.filter((shift) => !shift.claimed).length : 0);
  const unread = inbox.status === 'fulfilled' && !('error' in inbox.value) ? inbox.value.unread : 0;
  // No employee record here (an owner following a calendar link): the denial
  // is the whole page, not a card inside the employee frame.
  if (inbox.status === 'fulfilled' && 'error' in inbox.value && inbox.value.error === 'forbidden') {
    const role = access?.access.kind === 'tenant' ? access.role : null;
    return <ClientMessages area="employee">{role === 'owner' || role === 'location_manager' ? <NotAnEmployee role={role} /> : <AccessDenied />}</ClientMessages>;
  }

  const scheduleHref = access?.role === 'owner' || access?.role === 'location_manager' ? (scheduling ? '/owner/periods' : '/owner/employees') : undefined;
  const items = [
    ...(scheduling ? [
      { href: '/employee', label: t('navHome'), exact: true, icon: <House {...iconProps} /> },
      { href: '/employee/calendar', label: t('navCalendar'), icon: <CalendarBlank {...iconProps} /> },
    ] : []),
    // Desktop only (§3d.7): the phone bar is unchanged; on a phone the home's Tasks line leads there.
    ...(tasks ? [{ href: '/employee/tasks', label: tasksCopy('nav'), icon: <ListChecks {...iconProps} />, desktopOnly: true }] : []),
    { href: '/employee/notifications', label: n('bell'), icon: <Bell {...iconProps} />, badge: { value: unread, label: n('bellUnread', { count: unread }) } },
    { href: '/employee/preferences', label: t('navMe'), icon: photoUrl ? (
      // Private media needs the browser's session; the shared optimizer cannot serve it.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={photoUrl} alt="" width={22} height={22} className="size-[22px] rounded-full object-cover" />
    ) : <User {...iconProps} /> },
    ...(scheduleHref ? [{ href: scheduleHref, label: ownerNav('schedule'), icon: <CalendarDots {...iconProps} />, desktopOnly: true, otherInterface: true }] : []),
  ];
  // The clock uses the same startable shifts and location choices as attendance.
  const clockData = today.status === 'fulfilled' && !('error' in today.value) ? today.value : null;
  const time = timeFormat(locale, clockData?.timeZone ?? 'UTC');
  const clock = clockData ? {
    label: clockCopy(clockData.open ? 'clockOut' : 'clockIn'),
    icon: clockData.open ? <Stop {...iconProps} /> : <Play {...iconProps} />,
    form: <>
      {clockData.open && <p className="mb-4 text-sm">{clockCopy('activeSince', { time: time.format(new Date(clockData.open.clockedInAt)), location: clockData.open.locationName })}</p>}
      <ClockButton clockedIn={clockData.open !== null} shifts={clockData.shifts.filter((shift) => shift.startable).map((shift) => ({ id: shift.shiftId, label: `${time.format(new Date(shift.startsAt))}–${time.format(new Date(shift.endsAt))} · ${shift.locationName}` }))} locations={clockData.locations} timeZone={clockData.timeZone} />
    </>,
  } : undefined;
  const actions: QuickAction[] = [
    ...(scheduleHref ? [{ href: scheduleHref, label: ownerNav('schedule'), icon: <CalendarDots {...iconProps} /> }] : []),
    ...(assistantEnabled() && (access?.role === 'owner' || access?.role === 'location_manager') ? [{ href: '/employee?ask=1', label: ask('title'), icon: <Sparkle {...iconProps} /> }] : []),
    ...(scheduling ? [{ href: employeeExchangeHref(), label: t('actionShift'), icon: <CalendarDots {...iconProps} />, count: { value: count, label: t('actionShiftCount', { count }) } }] : []),
    ...(attendance ? [{ href: '/employee/attendance', label: t('navAttendance'), icon: <Monitor {...iconProps} /> }] : []),
    ...(scheduling ? [
      { href: '/employee/availability?add=available', label: t('actionAvailability'), icon: <UserCheck {...iconProps} /> },
      { href: '/employee/availability?add=unavailable', label: t('actionUnavailability'), icon: <XCircle {...iconProps} /> },
      { href: '/employee/leave', label: t('navLeave'), icon: <AirplaneTilt {...iconProps} /> },
    ] : []),
  ];

  return (
    <ClientMessages area="employee">
      <Shell
        width="narrow"
        settingsHref="/employee/preferences"
        scheduleHref={scheduleHref}
        bottomBar
        nav={<ShellNav label={t('navLabel')} items={items} bottomBar action={(actions.length > 0 || clock) && <QuickActions label={t('actionsTitle')} actions={actions} clock={clock} />} />}
      >
        {children}
      </Shell>
    </ClientMessages>
  );
}
