import { createTranslator } from 'next-intl';
import type { Transporter } from 'nodemailer';
import { z } from 'zod';
import en from '../../messages/en.json';
import et from '../../messages/et.json';
import { formatMoment } from '../i18n/dates';
import { emailChangeJobSchema } from '../jobs/email-change';
import { supportEmail } from '../site';
import { parseHost } from '../tenant/host';
import { prepareOwnerEmailChangeDelivery } from './owner-email-change-state';
import { transactionalEmail } from './transactional-email';

/**
 * The mails of an admin email change (ADR 0052): the confirmation link to the
 * new address, minted here so only a mailed link ever exists, and to the old
 * address a heads-up when the change is requested and a notice once it is made.
 */
export async function deliverEmailChange(data: unknown, transport: Pick<Transporter, 'sendMail'>): Promise<void> {
  try {
    const job = emailChangeJobSchema.parse(data);
    const from = { name: 'Staatus', address: z.string().email().parse(process.env.SMTP_FROM) };
    if (job.kind !== 'confirm') {
      const messages = job.locale === 'et' ? et : en;
      const t = createTranslator({ locale: job.locale, messages,
        namespace: job.kind === 'started' ? 'EmailChangeStartedEmail' : 'EmailChangeNoticeEmail' });
      const common = createTranslator({ locale: job.locale, messages, namespace: 'TransactionalEmail' });
      const support = supportEmail();
      await transport.sendMail({
        from, to: job.email, subject: t('subject'),
        ...transactionalEmail({
          locale: job.locale, title: t('title'), introduction: t('introduction'),
          action: t('action'), url: `mailto:${support}`, expiry: '',
          guidance: t('guidance'), security: t('security', { support }),
          recipient: common('recipient', { email: job.email }), footer: common('footer'),
        }),
      });
      return;
    }

    const root = z.string().regex(/^[a-z0-9.-]+$/i).parse(process.env.APP_ROOT_DOMAIN);
    const prepared = await prepareOwnerEmailChangeDelivery({ businessId: job.businessId, changeId: job.changeId });
    if (!prepared) return;
    const host = `${prepared.business.subdomain}.${root}`;
    if (parseHost(host, root).kind !== 'tenant') throw new Error('invalid_email_change_host');
    const url = new URL(`${process.env.NODE_ENV === 'production' ? 'https' : 'http'}://${host}/confirm-email`);
    // The fragment never reaches a server or its logs.
    url.hash = `token=${prepared.token}`;
    const messages = prepared.locale === 'et' ? et : en;
    const t = createTranslator({ locale: prepared.locale, messages, namespace: 'EmailChangeEmail' });
    const common = createTranslator({ locale: prepared.locale, messages, namespace: 'TransactionalEmail' });
    const to = z.string().max(320).email().parse(prepared.change.email);
    await transport.sendMail({
      from, to, subject: t('subject'),
      ...transactionalEmail({
        locale: prepared.locale, title: t('title'),
        introduction: t('introduction', { business: prepared.business.name }),
        action: t('action'), url: url.toString(),
        expiry: t('expiry', { expiresAt: formatMoment(prepared.locale, prepared.change.expiresAt, prepared.business.timeZone) }),
        guidance: t('guidance'), security: t('security'),
        recipient: common('recipient', { email: to }), footer: common('footer'),
      }),
    });
  } catch {
    // pg-boss persists failures, so SMTP responses, addresses and bearer links must not escape.
    throw new Error('email_change_delivery_failed');
  }
}
