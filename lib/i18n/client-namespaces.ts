import type english from '@/messages/en.json';

/**
 * The namespaces each `<ClientMessages area>` sends to the browser:
 * exactly those the client components rendered under that layout use.
 * `tests/guards/client-messages.test.ts` derives each list from the import graph and
 * prints the one it expects when a list misses a namespace or keeps an unused one.
 */
export const clientNamespaces = {
  // Marketing pages and the error and not-found pages outside every area.
  root: ['LandingDemo', 'M18Shared', 'PublicWorkspace', 'Register'],
  // Sign-in, password reset, invitation, join and email confirmation.
  auth: ['Auth', 'EmailChangeConfirm', 'JoinLink', 'Onboarding', 'Privacy'],
  kiosk: ['Kiosk'],
  offline: ['EmployeePortal', 'Offline'],
  moduleUnavailable: [],
  admin: [
    'AdminAccent', 'AdminAccountRequests', 'AdminBusinesses', 'AdminOwner', 'AdminOwnerEmail',
    'AdminRegion', 'Kit', 'LocaleSwitcher', 'OwnerMobile', 'OwnerRegion', 'OwnerSettings', 'Shell', 'VisualReviewFollowup',
  ],
  // The owner frame: nav, account menu, assistant and approvals. It rides on
  // every owner page, so each section's layout below sends its own set instead
  // of adding it here.
  owner: ['Assistant', 'Kit', 'LocaleSwitcher', 'M18Shared', 'OwnerLeave', 'OwnerMobile', 'OwnerNav', 'OwnerSwaps', 'ScheduleGrid', 'Shell', 'VisualReviewFollowup'],
  // `/owner`: the setup checklist until it is finished.
  ownerHome: ['CalendarAutoFill', 'Kit', 'M18Shared', 'OwnerEmployees', 'OwnerLocations', 'OwnerPeriods', 'OwnerRoles', 'ScheduleCreation'],
  // `/owner/periods/**`: the Schedule workspace, a period and its compliance.
  ownerSchedule: [
    'CalendarAutoFill', 'CalendarClipboard', 'CalendarContextMenu', 'CalendarDayNotes', 'CalendarDirectAssignment',
    'CalendarHistory', 'CalendarKeyboard', 'CalendarOpeningNavigation', 'CalendarPersonFilter', 'CalendarRestore',
    'CalendarReviewRecovery', 'CalendarReviewWarnings', 'CalendarUnavailability', 'CoverRequests', 'HoursAllowance', 'Kit',
    'ManagerDay', 'ManualShiftTime', 'OwnerAvailability', 'OwnerLeave', 'OwnerNav', 'OwnerPayroll', 'OwnerPeriodActions',
    'OwnerSwaps', 'ScheduleAssignment', 'ScheduleBuilder', 'ScheduleCalendar', 'ScheduleContact',
    'ScheduleGrid', 'ScheduleNavigation', 'ShiftHistory', 'StaffingDay',
  ],
  // `/owner/locations/**`: a location's staffing.
  ownerStaffing: [
    'CalendarAutoFill', 'Kit', 'M18Shared', 'OwnerEmployees', 'OwnerLocations', 'OwnerPeriods', 'OwnerRoles',
    'OwnerStaffing', 'ScheduleCreation', 'StaffingDay', 'StaffingRetime',
  ],
  // `/owner/employees/**`: the People tabs and a person's page.
  ownerPeople: [
    'CalendarAutoFill', 'EmployeeLeave', 'EmployeePairing', 'Gdpr', 'JoinLink', 'Kiosk', 'Kit', 'M18Shared',
    'OwnerAvailability', 'OwnerCalendarDisplay', 'OwnerCertifications', 'OwnerEmployees', 'OwnerHoursBasis',
    'OwnerLeaveRecord', 'OwnerLocations', 'OwnerManagers', 'OwnerPaidHoursSource', 'OwnerPeriods', 'OwnerRoles',
    'OwnerSetup', 'PeopleTable', 'PersonColor', 'PersonLeaving', 'ScheduleCalendar', 'ScheduleCreation',
  ],
  ownerSettings: [
    'AdminAccent', 'AdminRegion', 'ApiTokens', 'CalendarAutoFill', 'Kiosk', 'Kit', 'M18Shared', 'MonthDialSetting',
    'OwnerBreakRule', 'OwnerCalendarDisplay', 'OwnerEmployees', 'OwnerHoursBasis', 'OwnerLocations', 'OwnerOverview',
    'OwnerPaidHoursSource', 'OwnerPeriods', 'OwnerRegion', 'OwnerRoles', 'OwnerSettings', 'OwnerSetup', 'ScheduleCreation',
  ],
  ownerBilling: ['Billing'],
  ownerAttendance: ['Kit', 'M18Shared', 'OwnerAttendance', 'OwnerAttendanceAlerts', 'OwnerTips'],
  ownerPayroll: ['NetPay', 'OwnerPayroll'],
  ownerMessages: ['OwnerMessages'],
  // `/owner/tasks/**`: the projects list, a project's views and dock, and its recurring tasks.
  ownerTasks: ['Assistant', 'Kit', 'M18Shared', 'OwnerTaskRecurrences', 'OwnerTasks', 'ScheduleGrid'],
  manager: [
    'Assistant', 'CoverRequests', 'Kit', 'LocaleSwitcher', 'M18Shared', 'ManagerDay', 'OwnerLeave', 'OwnerMobile', 'OwnerNav',
    'OwnerSwaps', 'ScheduleGrid', 'Shell', 'VisualReviewFollowup',
  ],
  // `/employee/tasks/**`: completing, ticking and commenting on one's own tasks.
  employeeTasks: ['EmployeeTasks'],
  employee: [
    'Assistant', 'CoverRequests', 'EmployeeAgents', 'EmployeeAttendance', 'EmployeeAvailability', 'EmployeeCalendar', 'EmployeeCalendarFeed',
    'EmployeeClockEdit', 'EmployeeDaysOff', 'EmployeeHoursWish', 'EmployeeLeave', 'EmployeePhoto',
    'EmployeePreferences', 'EmployeeProfile', 'EmployeeShiftOffer', 'EmployeeSwaps', 'EmployeeTeamCalendar',
    'EmployeeWelcome', 'InstallApp', 'Kiosk', 'Kit', 'LocaleSwitcher',
    'M18Preferences', 'M18Shared', 'Notifications', 'OwnerLeaveRecord', 'OwnerMobile', 'OwnerPayroll',
    'PushDevice', 'ScheduleGrid', 'Shell', 'VisualReviewFollowup', 'WeekdayPreferences',
  ],
} as const satisfies Record<string, readonly (keyof typeof english)[]>;

export type ClientArea = keyof typeof clientNamespaces;
