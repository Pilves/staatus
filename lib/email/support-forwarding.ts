import { setTimeout } from 'node:timers/promises';
import { Resend, type Attachment } from 'resend';
import { z } from 'zod';

export function supportForwardingConfig() {
  const apiKey = process.env.RESEND_API_KEY || (process.env.SMTP_HOST === 'smtp.resend.com' ? process.env.SMTP_PASSWORD : undefined);
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  const address = z.email().safeParse(process.env.SUPPORT_EMAIL_ADDRESS);
  const destination = z.email().safeParse(process.env.SUPPORT_FORWARD_TO);
  if (!apiKey || !secret || !address.success || !destination.success || address.data.toLowerCase() === destination.data.toLowerCase()) return null;
  return { apiKey, secret, address: address.data.toLowerCase(), destination: destination.data };
}

// The account can permit only two API requests per second. Retry a short
// rate-limit window here so messages with attachments can make progress.
async function providerCall<T extends { error: { statusCode?: number | null } | null }>(call: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const result = await call();
    if (result.error?.statusCode !== 429 || attempt === 3) return result;
    await setTimeout(1000 * (attempt + 1));
  }
}

/** Provider callbacks relay platform support mail, never tenant notifications. */
export async function forwardSupportEmail(
  client: Resend,
  emailId: string,
  config: { address: string; destination: string },
): Promise<void> {
  const received = await providerCall(() => client.emails.receiving.get(emailId));
  if (received.error || !received.data) throw new Error('support_email_read_failed');
  const email = received.data;
  // Check the delivered envelope as well as the signed event; never relay other inboxes.
  if (!(email.received_for?.length ? email.received_for : email.to).some(address => address.toLowerCase() === config.address)) return;
  const attachments: Attachment[] = [];
  if (email.attachments.reduce((total, file) => total + file.size, 0) > 25 * 1024 * 1024) throw new Error('support_email_attachments_too_large');
  for (const attachment of email.attachments) {
    const result = await providerCall(() => client.emails.receiving.attachments.get({ emailId, id: attachment.id }));
    if (result.error || !result.data) throw new Error('support_email_attachment_failed');
    const download = await fetch(result.data.download_url, { signal: AbortSignal.timeout(15_000) });
    if (!download.ok) throw new Error('support_email_attachment_failed');
    const content = Buffer.from(await download.arrayBuffer());
    if (content.length > 25 * 1024 * 1024) throw new Error('support_email_attachments_too_large');
    // Bytes keep retry payloads stable when provider download URLs rotate.
    attachments.push({
      filename: attachment.filename ?? 'attachment',
      content: content.toString('base64'),
      contentType: attachment.content_type,
      ...(attachment.content_id ? { contentId: attachment.content_id.replace(/^<|>$/g, '') } : {}),
    });
  }
  const replyTo = email.reply_to?.length ? email.reply_to : [email.from];
  if (replyTo.some(address => /[\r\n]/.test(address))) throw new Error('support_email_sender_invalid');
  const sent = await providerCall(() => client.emails.send({
    from: `Staatus Support <${config.address}>`,
    to: [config.destination],
    replyTo,
    subject: email.subject || '(no subject)',
    text: email.text || '',
    ...(email.html ? { html: email.html } : {}),
    attachments,
  }, { idempotencyKey: `support-forward/${emailId}` }));
  if (sent.error || !sent.data) throw new Error('support_email_forward_failed');
}
