import { registerCalendarProvisionHandler } from '../../modules/scheduling/jobs/calendar-provision';
import { pool } from '../../db/client';
import { startAutoCloseScans } from '../../modules/attendance/jobs/auto-close';
import { startClockReminderScans } from '../../modules/attendance/jobs/clock-reminder';
import { startManagerAlertScans } from '../../modules/attendance/jobs/manager-alert';
import { startDueDigestScans } from '../../modules/tasks/jobs/due-scan';
import { startRecurrenceScans } from '../../modules/tasks/jobs/recurrence-scan';
import { registerCalendarAccessHandler } from './calendar-access';
import { startShiftReminderScans } from './shift-reminder';
import { registerManagerMessageHandler } from './manager-message';
import { startErasureAlertScans } from './gdpr-erasure-alert';
import { registerNotificationPushHandler } from './notification-push';
import { startPasswordResetWorker, stopPasswordResetJobs } from './password-reset';
import { alertOwner } from './platform-alert';
import { startQueueMonitor } from './queue-monitor';
import { startRetentionScans } from './retention';
import { registerSchedulingPublishHandlers } from '../../modules/scheduling/jobs/scheduling-publish';
import { startTelegramWorker, stopTelegramJobs } from './telegram';

let stopping = false;

async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  try {
    await Promise.all([stopPasswordResetJobs(), stopTelegramJobs()]);
  } catch {
    process.stderr.write('password_reset_worker_shutdown_failed\n');
    process.exitCode = 1;
    await alertOwner('Staatus worker shutdown failed: password_reset_worker_shutdown_failed');
  } finally {
    await pool.end();
  }
}

process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());

startErasureAlertScans();
startRetentionScans();
startAutoCloseScans();
startQueueMonitor();
startShiftReminderScans();
startClockReminderScans();
startManagerAlertScans();
startRecurrenceScans();
startDueDigestScans();

// The scheduling consumers share the worker's pg-boss instance and its
// shutdown; a second connection would buy nothing. That instance starts with or
// without SMTP: unconfigured mail only stands the two mail consumers down, so
// the container stays up and Telegram delivery, calendar sync, the retention
// sweep, the GDPR alert and the attendance auto-close keep running in
// production.
void Promise.all([
  startPasswordResetWorker().then(async (boss) => {
    await registerSchedulingPublishHandlers(boss);
    await registerCalendarAccessHandler(boss);
    await registerCalendarProvisionHandler(boss);
    await registerNotificationPushHandler(boss);
    await registerManagerMessageHandler(boss);
  }),
  startTelegramWorker(),
]).catch(async () => {
  process.stderr.write('password_reset_worker_start_failed\n');
  process.exitCode = 1;
  await alertOwner('Staatus worker failed to start: password_reset_worker_start_failed');
  await shutdown();
});
