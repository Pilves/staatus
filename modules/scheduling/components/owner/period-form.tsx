import { pageRequest } from '@/lib/auth/page-request';
import { eq } from 'drizzle-orm';
import { business } from '@/db/schema';
import { withTenantContext } from '@/db/client';
import { listPeriods } from '../../server/periods';
import { tenantStaffAccess } from '../../server/access';
import { PeriodFormFields, type PeriodFormProps } from './period-form-fields';
export type { NextDates } from './period-form-fields';

/** Resolve the calendar day on the server in the tenant's zone, also during setup. */
export async function PeriodForm(props: Omit<PeriodFormProps, 'today'>) {
  const request = await pageRequest();
  const access = await tenantStaffAccess(request);
  if ('error' in access) return null;
  const [tenant] = await withTenantContext(access.businessId, tx => tx.select({ timeZone: business.timeZone })
    .from(business).where(eq(business.id, access.businessId)));
  if (!tenant) return null;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timeZone }).format(new Date());
  const existing = props.periods ? null : await listPeriods(request);
  const periods = props.periods ?? (existing && 'periods' in existing ? existing.periods : []);
  return <PeriodFormFields {...props} periods={periods} today={today} />;
}
