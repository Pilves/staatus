import { and, eq, isNull } from 'drizzle-orm';
import { withTenantContext } from '@/db/client';
import { employee, user } from '@/db/schema';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '@/lib/auth/owner-access';
import { uuidPattern } from '@/lib/people/input';
import { hasPushDevice } from './enqueue';
import { preferencesFor, reminderLeads, type NotificationPreferences, type ReminderLead } from './preferences';

export type EmployeeNotificationSettings = {
  preferences: NotificationPreferences;
  shiftReminderMinutes: ReminderLead | null;
  connected: { email: boolean; telegram: boolean; push: boolean };
};

/** Owner-only, read-only summary. Resolve the employee in this tenant before reading global preferences. */
export async function readEmployeeNotificationSettings(request: OwnerRequest, employeeId: string): Promise<
  { settings: EmployeeNotificationSettings | null } | { error: OwnerAccessError }
> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'not_found' };
  return withTenantContext(access.businessId, async tx => {
    const [person] = await tx.select({ userId: employee.userId }).from(employee).where(and(
      eq(employee.businessId, access.businessId), eq(employee.id, employeeId), isNull(employee.erasedAt),
    ));
    if (!person) return { error: 'not_found' };
    if (!person.userId) return { settings: null };
    const [account] = await tx.select({
      preferences: user.notificationPreferences, channel: user.notificationChannel,
      lead: user.shiftReminderMinutes, email: user.email, telegram: user.telegramChatId,
    }).from(user).where(eq(user.id, person.userId));
    if (!account) return { settings: null };
    return { settings: {
      preferences: preferencesFor(account.preferences, account.channel),
      shiftReminderMinutes: reminderLeads.find(lead => lead === account.lead) ?? null,
      connected: { email: Boolean(account.email), telegram: account.telegram !== null,
        push: await hasPushDevice(tx, access.businessId, person.userId) },
    } };
  });
}
