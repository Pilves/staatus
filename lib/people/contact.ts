import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { StoredPhoto } from './photo';
import { withTenantContext } from '@/db/client';
import { employee, employeePhoto } from '@/db/schema';
import { tenantStaffAccess, readableEmployee, type OwnerRequest } from '@/lib/auth/tenant-access';

export type EmployeeContact = { name: string; phone: string | null; email: string | null; photoUrl: string | null };

/** Minimal staff read: never send the payroll/profile record to the calendar. */
export async function readEmployeeContact(request: OwnerRequest, employeeId: string): Promise<{ contact: EmployeeContact } | { error: string }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!z.string().uuid().safeParse(employeeId).success) return { error: 'invalid_id' } as const;
  return withTenantContext(access.businessId, async tx => {
    const allowed = await readableEmployee(tx, access, employeeId);
    if (allowed !== 'ok') return { error: allowed };
    const [person] = await tx.select({ firstName: employee.firstName, lastName: employee.lastName, phone: employee.phone, email: employee.email })
      .from(employee).where(and(eq(employee.businessId, access.businessId), eq(employee.id, employeeId)));
    const [photo] = await tx.select({ hash: employeePhoto.sha256 }).from(employeePhoto)
      .where(and(eq(employeePhoto.businessId, access.businessId), eq(employeePhoto.employeeId, employeeId)));
    return { contact: { name: `${person.firstName} ${person.lastName}`.trim(), phone: person.phone, email: person.email,
      photoUrl: photo ? `/api/owner/employees/${employeeId}/photo?version=${photo.hash.slice(0, 32)}` : null } satisfies EmployeeContact };
  });
}

/** Recheck the same authority on the image request; a URL grants no access. */
export async function readEmployeeContactPhoto(request: OwnerRequest, employeeId: string): Promise<{ photo: StoredPhoto } | { error: string }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!z.string().uuid().safeParse(employeeId).success) return { error: 'invalid_id' } as const;
  return withTenantContext(access.businessId, async tx => {
    const allowed = await readableEmployee(tx, access, employeeId);
    if (allowed !== 'ok') return { error: allowed };
    const [photo] = await tx.select({ bytes: employeePhoto.bytes, contentType: employeePhoto.contentType, sha256: employeePhoto.sha256 })
      .from(employeePhoto).where(and(eq(employeePhoto.businessId, access.businessId), eq(employeePhoto.employeeId, employeeId)));
    return photo ? { photo } : { error: 'not_found' as const };
  });
}
