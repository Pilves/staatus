import { registerNotificationEmailHandler } from './notification-email';
import { PgBoss } from 'pg-boss';
import type { Transporter } from 'nodemailer';
import { deliverEmailChange } from '../auth/owner-email-change-email';
import { deliverWorkspaceSignup } from '../auth/workspace-signup-email';
import { deliverOwnerInvitation } from '../auth/owner-invitation-email';
import { deliverEmployeeInvitation } from '../people/employee-invitation-email';
import { EMAIL_CHANGE_QUEUE } from './email-change';
import { EMPLOYEE_INVITATION_QUEUE } from './employee-invitation';
import { OWNER_INVITATION_QUEUE } from './owner-invitation';
import { alertOwner } from './platform-alert';
import {
  createResetEmailTransport,
  deliverPasswordReset,
  passwordResetEmailSchema,
  type PasswordResetEmail,
} from '../auth/reset-email';

export const PASSWORD_RESET_QUEUE = 'auth-password-reset';

let producer: Promise<PgBoss> | undefined;
let worker: Promise<PgBoss> | undefined;
let transport: Transporter | undefined;

function createBoss(supervise: boolean): PgBoss {
  if (!process.env.DATABASE_URL) throw new Error('missing_jobs_database');
  const boss = new PgBoss({
    connectionString: process.env.DATABASE_URL,
    migrate: false,
    createSchema: false,
    schedule: false,
    supervise,
    useListenNotify: false,
    reindex: false,
    persistQueueStats: false,
    persistWarnings: false,
    connectionTimeoutMillis: 10_000,
  });
  boss.on('error', () => process.stderr.write('password_reset_queue_error\n'));
  boss.on('warning', () => process.stderr.write('password_reset_queue_warning\n'));
  return boss;
}

export async function enqueuePasswordReset(data: PasswordResetEmail): Promise<string> {
  try {
    const payload = passwordResetEmailSchema.parse(data);
    if (!producer) {
      const boss = createBoss(false);
      producer = boss.start().catch(async () => {
        producer = undefined;
        await boss.stop().catch(() => {});
        throw new Error('password_reset_queue_unavailable');
      });
    }
    const boss = await producer;
    const id = await boss.send(PASSWORD_RESET_QUEUE, payload, {
      retryLimit: 3,
      retryDelay: 30,
      retryBackoff: true,
      expireInSeconds: 120,
      retentionSeconds: 3600,
      deleteAfterSeconds: 3600,
    });
    if (!id) throw new Error('password_reset_not_queued');
    return id;
  } catch {
    throw new Error('password_reset_queue_unavailable');
  }
}

/**
 * The mail transport, or `undefined` with a reason on stderr — never a throw.
 * The boss also carries the scheduling, Telegram, retention and GDPR consumers,
 * so mail must not be able to take the container down with it.
 *
 * Intent is read from the four variables an operator has to supply. SMTP_PORT
 * and SMTP_SECURE are excluded on purpose: the production compose file passes
 * them as `${SMTP_PORT:-587}` and `${SMTP_SECURE:-false}`, so they are always
 * set in the container and would make every mailless deployment look
 * half-configured.
 */
function createMailer(): Transporter | undefined {
  const intended = ['SMTP_HOST', 'SMTP_FROM', 'SMTP_USER', 'SMTP_PASSWORD']
    .some((key) => process.env[key]);
  if (!intended) {
    process.stderr.write('password_reset_mail_handlers_not_registered\n');
    return undefined;
  }
  try {
    return createResetEmailTransport();
  } catch {
    // Distinct from the line above: somebody meant to configure mail and got it
    // wrong, which is worth waking up for. Never the thrown error and never the
    // values — the code is the whole signal.
    process.stderr.write('password_reset_mail_configuration_invalid\n');
    // Without this the worker runs mailless and only this log line says so:
    // resets and invitations queue up unsent until someone reads the logs.
    void alertOwner('Staatus worker: SMTP is configured but invalid, so password resets, '
      + 'invitations and email notifications are not being sent. Check SMTP_* '
      + '(SMTP_FROM must be a bare address).');
    return undefined;
  }
}

export async function startPasswordResetWorker(): Promise<PgBoss> {
  if (worker) return worker;
  worker = (async () => {
    const mailer = createMailer();
    transport = mailer;
    const boss = createBoss(true);
    try {
      await boss.start();
      await registerNotificationEmailHandler(boss, mailer);
      // Acknowledge obsolete expiry emails already queued before the free-access cutover.
      await boss.work('billing-free-access-reminder', { batchSize: 50, pollingIntervalSeconds: 60 }, async () => undefined);
      if (mailer) {
        await boss.work(PASSWORD_RESET_QUEUE, { batchSize: 1, pollingIntervalSeconds: 2 }, async (jobs) => {
          for (const job of jobs) await deliverPasswordReset(job.data, mailer);
        });
        await boss.work(OWNER_INVITATION_QUEUE, { batchSize: 1, pollingIntervalSeconds: 2 }, async (jobs) => {
          for (const job of jobs) {
            if (job.data && typeof job.data === 'object' && 'signupId' in job.data) await deliverWorkspaceSignup(job.data, mailer);
            else await deliverOwnerInvitation(job.data, mailer);
          }
        });
        await boss.work(EMPLOYEE_INVITATION_QUEUE, { batchSize: 1, pollingIntervalSeconds: 2 }, async (jobs) => {
          for (const job of jobs) await deliverEmployeeInvitation(job.data, mailer);
        });
        await boss.work(EMAIL_CHANGE_QUEUE, { batchSize: 1, pollingIntervalSeconds: 2 }, async (jobs) => {
          for (const job of jobs) await deliverEmailChange(job.data, mailer);
        });
      }
      return boss;
    } catch {
      await boss.stop().catch(() => {});
      mailer?.close();
      throw new Error('password_reset_worker_start_failed');
    }
  })().catch(() => {
    worker = undefined;
    throw new Error('password_reset_worker_start_failed');
  });
  return worker;
}

export async function stopPasswordResetJobs(): Promise<void> {
  const activeWorker = worker;
  const activeProducer = producer;
  worker = undefined;
  producer = undefined;
  try {
    if (activeWorker) await (await activeWorker).stop({ graceful: true, timeout: 120_000 });
    if (activeProducer) await (await activeProducer).stop({ graceful: true });
  } finally {
    transport?.close();
    transport = undefined;
  }
}
