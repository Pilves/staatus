import { createTranslator } from 'next-intl';
import type { Transporter } from 'nodemailer';
import { z } from 'zod';
import en from '../../messages/en.json';
import et from '../../messages/et.json';
import { localePath } from '../site';
import { signupOrigin } from './signup-host';
import { transactionalEmail } from './transactional-email';
import { prepareWorkspaceSignupDelivery } from './workspace-signup';

const signupMail = z.object({ signupId: z.string().uuid(), locale: z.enum(['en', 'et']) }).strict();

export async function deliverWorkspaceSignup(data: unknown, mailer: Pick<Transporter, 'sendMail'>) {
  try {
    const { signupId, locale } = signupMail.parse(data);
    const from = z.string().email().parse(process.env.SMTP_FROM);
    const origin = new URL(signupOrigin());
    const signup = await prepareWorkspaceSignupDelivery(signupId);
    if (!signup) return;
    const url = new URL(localePath('/register', locale), origin);
    url.searchParams.set('confirm', '1');
    url.hash = `token=${signup.token}`;
    const messages = locale === 'et' ? et : en;
    const t = createTranslator({ locale, messages, namespace: 'WorkspaceSignupEmail' });
    const common = createTranslator({ locale, messages, namespace: 'TransactionalEmail' });
    await mailer.sendMail({
      from: { name: 'Staatus', address: from }, to: signup.email, subject: t('subject'),
      ...transactionalEmail({
        locale, url: url.toString(), title: t('title'),
        introduction: t('intro', { business: signup.name, address: `${signup.subdomain}.${origin.host}` }),
        action: t('action'), expiry: t('expiry'), guidance: t('guidance'), security: t('security'),
        recipient: common('recipient', { email: signup.email }), footer: common('footer'),
      }),
    });
  } catch {
    // pg-boss stores the error. Neither mail addresses nor the confirmation link may reach it.
    throw new Error('workspace_signup_delivery_failed');
  }
}
