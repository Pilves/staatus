import { z } from 'zod';
import { enqueueJob, type TenantTransaction } from './enqueue';

export const EMAIL_CHANGE_QUEUE = 'auth-email-change';
// `confirm` carries ids only: the delivery reads the address and mints the token.
// `started` (at request) and `notice` (once changed) go to the old address, which
// `notice` must carry because no row holds it after the change; neither names the new one.
const oldAddress = { email: z.string().max(320).email(), locale: z.enum(['en', 'et']) };
export const emailChangeJobSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('confirm'), businessId: z.string().uuid(), changeId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('started'), ...oldAddress }).strict(),
  z.object({ kind: z.literal('notice'), ...oldAddress }).strict(),
]);
export type EmailChangeJob = z.infer<typeof emailChangeJobSchema>;

export async function enqueueEmailChange(tx: TenantTransaction, data: EmailChangeJob): Promise<string> {
  try {
    const payload = emailChangeJobSchema.parse(data);
    return await enqueueJob(tx, EMAIL_CHANGE_QUEUE, payload);
  } catch {
    throw new Error('email_change_queue_unavailable');
  }
}
