import { transactionalEmail } from './transactional-email';
import { eq } from 'drizzle-orm';
import { createTranslator } from 'next-intl';
import nodemailer, { type Transporter } from 'nodemailer';
import { z } from 'zod';
import { db } from '../../db/client';
import { user } from '../../db/schema';
import en from '../../messages/en.json';
import et from '../../messages/et.json';
import { authorizeIdentity, resolveAuthHost } from './access';
import { isSameOrigin } from './http';
import { createPasswordResetToken } from './password-reset';

export const passwordResetEmailSchema = z.object({
  email: z.string().trim().toLowerCase().max(320).email(),
  origin: z.string().max(2048).url(),
  locale: z.enum(['en', 'et']),
}).strict();

export type PasswordResetEmail = z.infer<typeof passwordResetEmailSchema>;

export function createResetEmailTransport(): Transporter {
  const config = z.object({
    SMTP_HOST: z.string().min(1).regex(/^[^\s/:]+$/),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURE: z.enum(['true', 'false']).default('false'),
    SMTP_FROM: z.string().email(),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
  }).safeParse(process.env);
  if (!config.success) throw new Error('invalid_smtp_configuration');
  const smtp = config.data;
  if (Boolean(smtp.SMTP_USER) !== Boolean(smtp.SMTP_PASSWORD)) {
    throw new Error('invalid_smtp_configuration');
  }

  return nodemailer.createTransport({
    host: smtp.SMTP_HOST,
    port: smtp.SMTP_PORT,
    secure: smtp.SMTP_SECURE === 'true',
    requireTLS: process.env.NODE_ENV === 'production' && smtp.SMTP_SECURE !== 'true',
    auth: smtp.SMTP_USER ? { user: smtp.SMTP_USER, pass: smtp.SMTP_PASSWORD } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    dnsTimeout: 10_000,
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}

export async function deliverPasswordReset(
  data: unknown,
  transport: Pick<Transporter, 'sendMail'>,
): Promise<void> {
  try {
    const payload = passwordResetEmailSchema.parse(data);
    const origin = new URL(payload.origin);
    const request = new Request(payload.origin, {
      headers: { host: origin.host, origin: payload.origin },
    });
    if (!isSameOrigin(request)) throw new Error('invalid_reset_origin');
    const host = await resolveAuthHost(request);
    if (!host) return;

    const [account] = await db.select({ id: user.id, email: user.email, isPlatformAdmin: user.isPlatformAdmin })
      .from(user)
      .where(eq(user.email, payload.email))
      .limit(1);
    if (!account || !await authorizeIdentity(account, host)) return;

    const reset = await createPasswordResetToken(account.id, account.email);
    if (!reset) return;
    const url = new URL('/reset-password', origin);
    url.hash = `token=${reset.token}`;
    const t = createTranslator({
      locale: payload.locale,
      messages: payload.locale === 'et' ? et : en,
      namespace: 'ResetPasswordEmail',
    });

    const common = createTranslator({ locale: payload.locale, messages: payload.locale === 'et' ? et : en, namespace: 'TransactionalEmail' });

    await transport.sendMail({
      from: { name: 'Staatus', address: z.string().email().parse(process.env.SMTP_FROM) },
      to: account.email,
      subject: t('subject'),
      ...transactionalEmail({
        locale: payload.locale,
        title: t('title'),
        introduction: t('introduction'),
        action: t('action'),
        url: url.toString(),
        expiry: t('expiry'),
        guidance: t('guidance'),
        security: t('security'),
        recipient: common('recipient', { email: account.email }),
        footer: common('footer'),
      }),
    });
  } catch {
    // pg-boss persists job errors; never persist SMTP responses or bearer tokens.
    throw new Error('password_reset_delivery_failed');
  }
}
