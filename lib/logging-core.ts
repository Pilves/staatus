import pino from 'pino';

export const events = {
  signOutEverywhere: 'auth.sign_out_everywhere.failed',
  businessCreate: 'admin.business.create.failed',
  ownerAssign: 'admin.owner.assign.failed',
  ownerInvitationRequest: 'admin.owner.invitation.request.failed',
  ownerEmailChange: 'admin.owner.email_change.failed',
  schedulingSet: 'admin.scheduling.set.failed',
  businessList: 'admin.business.list.failed',
  ownerRead: 'admin.owner.read.failed',
  schedulingRead: 'admin.scheduling.read.failed',
  accentSet: 'admin.accent.set.failed',
  regionSet: 'admin.region.set.failed',
  regionRead: 'admin.region.read.failed',
  ownerManagementRead: 'owner.management.read.failed',
  ownerLocationWrite: 'owner.location.write.failed',
  ownerRoleWrite: 'owner.role.write.failed',
  ownerEmployeeWrite: 'owner.employee.write.failed',
  ownerAvailabilityWrite: 'owner.availability.write.failed',
  ownerStaffingWrite: 'owner.staffing.write.failed',
  ownerCertificationRead: 'owner.certification.read.failed',
  ownerCertificationWrite: 'owner.certification.write.failed',
  ownerPublishWrite: 'owner.publish.write.failed',
  ownerPeriodGenerate: 'owner.period.generate.failed',
  notificationSettingsRead: 'user.notification.settings.read.failed',
  notificationSettingsWrite: 'user.notification.settings.write.failed',
  notificationTelegramLink: 'user.notification.telegram.link.failed',
  notificationPushSubscription: 'user.notification.push.subscription.failed',
  notificationPushTest: 'user.notification.push.test.failed',
  telegramWebhook: 'telegram.webhook.failed',
  employeeNotificationRead: 'employee.notification.read.failed',
  ownerNotificationRead: 'owner.notification.read.failed',
  employeeNotificationTest: 'employee.notification.test.failed',
  employeeNotificationOutcomes: 'employee.notification.outcomes.failed',
  ownerGdprRead: 'owner.gdpr.read.failed',
  ownerGdprWrite: 'owner.gdpr.write.failed',
  gdprExportRead: 'gdpr.export.read.failed',
  ownerShiftWrite: 'owner.shift.write.failed',
  ownerMessageWrite: 'owner.message.write.failed',
  // Open-shift claims write the same swap request, so they share the pair.
  employeeSwapRead: 'employee.swap.read.failed',
  employeeSwapWrite: 'employee.swap.write.failed',
  ownerSwapRead: 'owner.swap.read.failed',
  ownerSwapWrite: 'owner.swap.write.failed',
  ownerCoverRead: 'owner.cover.read.failed',
  ownerCoverWrite: 'owner.cover.write.failed',
  employeeCoverRead: 'employee.cover.read.failed',
  employeeCoverWrite: 'employee.cover.write.failed',
  logoWrite: 'admin.logo.write.failed',
  logoRead: 'tenant.logo.read.failed',
  ownerLeaveRead: 'owner.leave.read.failed',
  ownerLeaveWrite: 'owner.leave.write.failed',
  employeeLeaveRead: 'employee.leave.read.failed',
  employeeLeaveWrite: 'employee.leave.write.failed',
  ownerCalendarRetry: 'owner.calendar.retry.failed',
  ownerManagerWrite: 'owner.manager.write.failed',
  ownerSettingsWrite: 'owner.settings.write.failed',
  ownerBillingCheckout: 'owner.billing.checkout.failed',
  employeeAttendanceRead: 'employee.attendance.read.failed',
  employeeAttendanceWrite: 'employee.attendance.write.failed',
  ownerAttendanceRead: 'owner.attendance.read.failed',
  ownerAttendanceExport: 'owner.attendance.export.failed',
  ownerTipPoolWrite: 'owner.attendance.tips.write.failed',
  ownerTaskRead: 'owner.tasks.read.failed',
  ownerTaskWrite: 'owner.tasks.write.failed',
  employeeTaskRead: 'employee.tasks.read.failed',
  employeeTaskWrite: 'employee.tasks.write.failed',
  // A deleted task leaves this record of who deleted which (tasks.md §3d.3 "Delete").
  taskDelete: 'tasks.task.delete',
  ownerPayrollExport: 'owner.payroll.export.failed',
  ownerPayrollWrite: 'owner.payroll.write.failed',
  employeePreferenceWrite: 'employee.preference.write.failed',
  calendarFeedRead: 'scheduling.calendar_feed.read.failed',
  employeeAvailabilityWrite: 'employee.availability.write.failed',
  businessUpdate: 'admin.business.update.failed',
  retentionFloorSkip: 'retention.floor.skip',
  ownerApiTokenRead: 'owner.api_token.read.failed',
  ownerApiTokenWrite: 'owner.api_token.write.failed',
  // The operations API: one record per catalog call, success or not.
  apiCall: 'api.v1.call',
  ownerKioskDeviceWrite: 'owner.kiosk.device.write.failed',
  kioskPinWrite: 'kiosk.pin.write.failed',
  kioskRead: 'kiosk.read.failed',
  kioskClockWrite: 'kiosk.clock.write.failed',
  // The employee's own profile write on Me.
  profileWrite: 'employee.profile.write.failed',
  // Ask Staatus: one record per turn and one per confirmed write.
  assistantTurn: 'assistant.turn',
  assistantConfirm: 'assistant.confirm',
  // Account requests: the admin list and approve/decline.
  accountRequestRead: 'admin.account_request.read.failed',
  accountRequestHandle: 'admin.account_request.handle.failed',
  employeeContactRead: 'employee.contact.read.failed',
  employeeContactPhotoRead: 'employee.contact.photo.read.failed',
  employeePhotoRead: 'employee.photo.read.failed',
  employeePhotoWrite: 'employee.photo.write.failed',
  ownerEmployeeExport: 'owner.employee.export.failed',
  oauthRegister: 'oauth.register.failed',
  oauthToken: 'oauth.token.failed',
  oauthAuthorize: 'oauth.authorize.failed',
  employeeAgentRevoke: 'employee.agent.revoke.failed',
} as const;

// Pino handles broken pipes; non-retrying synchronous writes keep other sink failures local.
const logger = pino({
  base: null,
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: (severity) => ({ severity }) },
}, pino.destination({ dest: 2, sync: true, retryEAGAIN: () => false }));

export function logAdminFailure(operation: keyof typeof events): void {
  if (typeof operation !== 'string' || !Object.hasOwn(events, operation)) return;
  try {
    logger.error({ event: events[operation] });
  } catch {
    // A broken log sink must not replace the existing sanitized response or recovery state.
  }
}

/**
 * One record per operations-API call: which token (null for a
 * session caller), which operation, and the outcome code. Nothing from the
 * request or the result is written — the fields are the two identifiers and
 * a code from a closed vocabulary, checked here so a caller cannot widen them.
 */
export function logApiCall(tokenId: string | null, operation: string, outcome: string): void {
  const safe = (value: string, max: number) => (typeof value === 'string' && /^[a-z0-9_.:-]+$/i.test(value) ? value.slice(0, max) : 'invalid');
  try {
    logger.info({
      event: events.apiCall,
      tokenId: tokenId === null ? null : safe(tokenId, 36),
      operation: safe(operation, 64),
      outcome: safe(outcome, 64),
    });
  } catch {
    // A broken log sink must not fail the call it describes.
  }
}

/**
 * A task deleted by staff (tasks.md §3d.3 "Delete"): the actor and the task, two
 * uuids and nothing else — the title may name a person.
 */
export function logTaskDelete(actorUserId: string, taskId: string): void {
  const uuid = (value: string) => (/^[0-9a-f-]{36}$/i.test(value) ? value : 'invalid');
  try {
    logger.info({ event: events.taskDelete, actorUserId: uuid(actorUserId), taskId: uuid(taskId) });
  } catch {
    // A broken log sink must not fail the delete it records.
  }
}

/**
 * One record per Ask Staatus turn or confirmed write: which kind, the
 * operation a confirm ran (null for a turn), the outcome code, and how many
 * model rounds and read calls a turn took. Same closed vocabulary as
 * `logApiCall`; no prompt, no answer, no identifier of the person.
 */
export function logAssistant(
  kind: 'assistantTurn' | 'assistantConfirm',
  detail: { operation: string | null; outcome: string; rounds?: number; reads?: number },
): void {
  const safe = (value: string, max: number) => (typeof value === 'string' && /^[a-z0-9_.:-]+$/i.test(value) ? value.slice(0, max) : 'invalid');
  const count = (value: number | undefined) => (Number.isInteger(value) ? value : undefined);
  try {
    logger.info({
      event: events[kind],
      operation: detail.operation === null ? null : safe(detail.operation, 64),
      outcome: safe(detail.outcome, 64),
      rounds: count(detail.rounds),
      reads: count(detail.reads),
    });
  } catch {
    // A broken log sink must not fail the turn it describes.
  }
}
