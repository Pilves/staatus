import { z } from 'zod';
import { enqueueJob, type TenantTransaction } from './enqueue';

export const OWNER_INVITATION_QUEUE = 'auth-owner-invitation';
export const ownerInvitationJobSchema = z.object({
  businessId: z.string().uuid(),
  invitationId: z.string().uuid(),
  locale: z.enum(['en', 'et']),
}).strict();
export type OwnerInvitationJob = z.infer<typeof ownerInvitationJobSchema>;

export async function enqueueOwnerInvitation(tx: TenantTransaction, data: OwnerInvitationJob): Promise<string> {
  try {
    const payload = ownerInvitationJobSchema.parse(data);
    return await enqueueJob(tx, OWNER_INVITATION_QUEUE, payload);
  } catch {
    throw new Error('owner_invitation_queue_unavailable');
  }
}
