import { leftBy } from '@/lib/people/left';
import type { PgBoss } from 'pg-boss';
import type { Transporter } from 'nodemailer';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { createTranslator } from 'next-intl';
import { withTenantContext } from '@/db/client';
import { transactionalEmail } from '@/lib/auth/transactional-email';
import { recordDeliveryOutcome, type DeliveryErrorClass } from '@/lib/notifications/delivery';
import en from '@/messages/en.json';
import et from '@/messages/et.json';

const payloadSchema = z.object({ businessId: z.string().uuid(), logId: z.string().uuid(), text: z.string().min(1).max(4096) }).strict();
/** Nodemailer carries the SMTP reply code on `responseCode`; a 4xx/5xx is the relay saying no. */
function classify(error: unknown): DeliveryErrorClass {
  if (error instanceof Error && error.message === 'mail_not_configured') return 'unconfigured';
  const code = (error as { responseCode?: unknown })?.responseCode;
  return typeof code === 'number' && code >= 400 ? 'rejected' : 'transport';
}
export async function deliverNotificationEmail(data: unknown, transport: Pick<Transporter, 'sendMail'> | undefined,
  attempt?: { retryCount: number; retryLimit: number }) {
  const payload = payloadSchema.parse(data);
  try {
    const account = await withTenantContext(payload.businessId, async (tx) => (await tx.execute(sql`
      select u.email,u.locale,b.subdomain,n.event_type from scheduling.notification_log n
      join public."user" u on u.id=n.recipient_user_id
      join public.membership m on m.user_id=u.id and m.business_id=n.business_id
      join public.business b on b.id=n.business_id
      where n.business_id=${payload.businessId} and n.id=${payload.logId} and n.channel='email' and n.status='queued'
        and not exists (select 1 from public.employee e where e.business_id=n.business_id and e.user_id=n.recipient_user_id and ${leftBy('e', sql`now()`)})
    `)).rows[0]);
    if (!account) { await recordDeliveryOutcome(payload, 'failed'); return; }
    if (!transport) throw new Error('mail_not_configured');
    const locale = account.locale === 'en' ? 'en' : 'et';
    const messages = locale === 'en' ? en : et;
    const t = createTranslator({ locale, messages, namespace: 'NotificationEmail' });
    const events = createTranslator({ locale, messages, namespace: 'EmployeeNotifications' });
    const common = createTranslator({ locale, messages, namespace: 'TransactionalEmail' });
    const root = z.string().regex(/^[a-z0-9.-]+$/i).parse(process.env.APP_ROOT_DOMAIN);
    const origin = `${process.env.NODE_ENV === 'production' ? 'https' : 'http'}://${String(account.subdomain)}.${root}`;
    await transport.sendMail({
      from: { name: 'Staatus', address: z.string().email().parse(process.env.SMTP_FROM) },
      to: z.string().email().parse(account.email),
      subject: events(`event_${String(account.event_type)}` as Parameters<typeof events>[0]),
      messageId: `<notification-${payload.logId}@${root}>`,
      ...transactionalEmail({ locale, title: events(`event_${String(account.event_type)}` as Parameters<typeof events>[0]),
        introduction: payload.text, action: t('action'), url: `${origin}/employee/notifications`, expiry: '',
        guidance: t('preferences', { url: `${origin}/employee/preferences#channel` }), security: t('reason'),
        recipient: String(account.email), footer: common('footer'), }),
    });
    await recordDeliveryOutcome(payload, 'sent');
  } catch (error) {
    if (attempt && attempt.retryCount >= attempt.retryLimit) await recordDeliveryOutcome(payload, 'failed', classify(error));
    throw new Error('notification_email_delivery_failed');
  }
}
export async function registerNotificationEmailHandler(boss: PgBoss, transport: Pick<Transporter, 'sendMail'> | undefined) {
  await boss.work('notification-email', { batchSize: 1, pollingIntervalSeconds: 2, includeMetadata: true }, async (jobs) => {
    for (const job of jobs) await deliverNotificationEmail(job.data, transport, job);
  });
}
