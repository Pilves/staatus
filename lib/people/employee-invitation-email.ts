import { transactionalEmail } from '../auth/transactional-email';
import { createTranslator } from 'next-intl';
import type { Transporter } from 'nodemailer';
import { z } from 'zod';
import en from '../../messages/en.json';
import et from '../../messages/et.json';
import { formatMoment } from '../i18n/dates';
import { employeeInvitationJobSchema } from '../jobs/employee-invitation';
import { parseHost } from '../tenant/host';
import { prepareEmployeeInvitationDelivery } from './employee-invitations';

const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The invitation mail (§3.6). Same shape and same guards as
 * `lib/auth/owner-invitation-email.ts`: the token is minted here, the link
 * carries it in the fragment so it never reaches a server log, and every
 * failure throws one fixed code because pg-boss persists what it is given.
 *
 * `kind=employee` is what tells the shared `/accept-invitation` page which
 * account it is setting up; the token stays out of the query string.
 */
export async function deliverEmployeeInvitation(
  data: unknown,
  transport: Pick<Transporter, 'sendMail'>,
): Promise<void> {
  try {
    const payload = employeeInvitationJobSchema.parse(data);
    const from = z.string().email().parse(process.env.SMTP_FROM);
    const root = process.env.APP_ROOT_DOMAIN?.trim().toLowerCase();
    if (!root || root.length > 253 || !root.includes('.') ||
      !root.split('.').every((label) => dnsLabel.test(label)) || /^\d+\.\d+\.\d+\.\d+$/.test(root)) {
      throw new Error('invalid_invitation_domain');
    }

    const prepared = await prepareEmployeeInvitationDelivery({
      businessId: payload.businessId, invitationId: payload.invitationId,
    });
    if (!prepared) return;
    const subdomain = prepared.business.subdomain;
    if (!dnsLabel.test(subdomain)) throw new Error('invalid_invitation_subdomain');
    const host = `${subdomain}.${root}`;
    if (host.length > 253 || parseHost(host, root).kind !== 'tenant') throw new Error('invalid_invitation_host');
    const url = new URL(`https://${host}/accept-invitation`);
    url.searchParams.set('kind', 'employee');
    url.hash = `token=${prepared.token}`;
    const t = createTranslator({
      locale: payload.locale,
      messages: payload.locale === 'et' ? et : en,
      namespace: 'EmployeeInvitationEmail',
    });
    const expiresAt = formatMoment(payload.locale, new Date(prepared.invitation.expiresAt), prepared.business.timeZone);

    const common = createTranslator({ locale: payload.locale, messages: payload.locale === 'et' ? et : en, namespace: 'TransactionalEmail' });

    await transport.sendMail({
      from: { name: 'Staatus', address: from },
      to: z.string().max(320).email().parse(prepared.invitation.email),
      subject: t('subject', { business: prepared.business.name }),
      ...transactionalEmail({
        locale: payload.locale,
        title: t('title'),
        introduction: t('introduction', { business: prepared.business.name }),
        action: t('action'),
        url: url.toString(),
        expiry: t('expiry', { expiresAt }),
        guidance: t('guidance'),
        security: t('security'),
        recipient: common('recipient', { email: prepared.invitation.email }),
        footer: common('footer'),
      }),
    });
  } catch {
    throw new Error('employee_invitation_delivery_failed');
  }
}
