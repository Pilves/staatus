import { Resend } from 'resend';
import { z } from 'zod';
import { authJson } from '@/lib/auth/http';
import { parseHost } from '@/lib/tenant/host';
import { forwardSupportEmail, supportForwardingConfig } from '@/lib/email/support-forwarding';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  if (parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '').kind !== 'admin') {
    return authJson({ error: 'not_found' }, 404);
  }
  const config = supportForwardingConfig();
  if (!config) return authJson({ error: 'not_configured' }, 503);
  const reader = request.body?.getReader();
  if (!reader) return authJson({ error: 'invalid_request' }, 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 64 * 1024) {
        void reader.cancel().catch(() => {});
        return authJson({ error: 'body_too_large' }, 413);
      }
      chunks.push(value);
    }
  } catch { return authJson({ error: 'invalid_request' }, 400); }
  finally { reader.releaseLock(); }
  const client = new Resend(config.apiKey);
  let event;
  try {
    event = client.webhooks.verify({
      payload: Buffer.concat(chunks).toString('utf8'),
      headers: {
        id: request.headers.get('svix-id') ?? '',
        timestamp: request.headers.get('svix-timestamp') ?? '',
        signature: request.headers.get('svix-signature') ?? '',
      },
      webhookSecret: config.secret,
    });
  } catch { return authJson({ error: 'invalid_signature' }, 400); }
  if (event.type !== 'email.received') return authJson({ received: true });
  const emailId = z.uuid().safeParse(event.data.email_id);
  if (!emailId.success) return authJson({ error: 'invalid_request' }, 400);
  try { await forwardSupportEmail(client, emailId.data, config); }
  catch {
    // Fixed event only: customer messages, addresses and provider errors stay out of logs.
    process.stderr.write('support_email_forward_failed\n');
    return authJson({ error: 'service_unavailable' }, 503);
  }
  return authJson({ received: true });
}
