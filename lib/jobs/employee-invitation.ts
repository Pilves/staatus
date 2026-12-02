import { z } from 'zod';
import { enqueueJob, type TenantTransaction } from './enqueue';

export const EMPLOYEE_INVITATION_QUEUE = 'auth-employee-invitation';
export const employeeInvitationJobSchema = z.object({
  businessId: z.string().uuid(),
  invitationId: z.string().uuid(),
  locale: z.enum(['en', 'et']),
}).strict();
export type EmployeeInvitationJob = z.infer<typeof employeeInvitationJobSchema>;

export async function enqueueEmployeeInvitation(tx: TenantTransaction, data: EmployeeInvitationJob): Promise<string> {
  try {
    const payload = employeeInvitationJobSchema.parse(data);
    return await enqueueJob(tx, EMPLOYEE_INVITATION_QUEUE, payload);
  } catch {
    throw new Error('employee_invitation_queue_unavailable');
  }
}
