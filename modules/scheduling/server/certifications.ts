import { and, asc, count, eq, isNull } from 'drizzle-orm';
import { withTenantContext } from '../../../db/client';
import { certification, employeeCertification, employee } from '../../../db/schema/index';
import { isoDateValue, uuidPattern } from '../../../lib/people/input';
import { ownerAccess, ownsEmployee, type OwnerAccessError, type OwnerRequest } from '@/modules/scheduling/server/access';
import { z } from 'zod';

export type CertificationSummary = { id: string; name: string };
export type EmployeeCertificationRow = { employeeId: string; certificationId: string; issuedDate: string };

type CertError = OwnerAccessError | 'invalid_request' | 'invalid_id' | 'name_taken' | 'referenced' | 'unknown_employee';

const certInput = z.object({ name: z.string().max(100).transform((v) => v.trim()).refine((v) => v.length > 0 && !v.includes('\0')) }).strict();
const assignInput = z.object({ employeeId: z.string().regex(uuidPattern), issuedDate: isoDateValue }).strict();

const columns = { id: certification.id, name: certification.name };

export async function listCertifications(request: OwnerRequest): Promise<{ certifications: CertificationSummary[] } | { error: CertError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;

  const certifications = await withTenantContext(access.businessId, (tx) => tx.select(columns).from(certification)
    .where(eq(certification.businessId, access.businessId))
    .orderBy(asc(certification.name), asc(certification.id)));
  return { certifications };
}

export async function createCertification(request: OwnerRequest, input: unknown): Promise<{ certification: CertificationSummary } | { error: CertError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const parsed = certInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  const [created] = await withTenantContext(access.businessId, (tx) => tx.insert(certification)
    .values({ businessId: access.businessId, name: parsed.data.name })
    .onConflictDoNothing({ target: [certification.businessId, certification.name] })
    .returning(columns));
  return created ? { certification: created } : { error: 'name_taken' };
}

export async function updateCertification(request: OwnerRequest, certificationId: string, input: unknown): Promise<{ certification: CertificationSummary } | { error: CertError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(certificationId)) return { error: 'invalid_id' };
  const parsed = certInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  const [updated] = await withTenantContext(access.businessId, (tx) => tx.update(certification)
    .set({ name: parsed.data.name })
    .where(and(eq(certification.id, certificationId), eq(certification.businessId, access.businessId)))
    .returning(columns));
  return updated ? { certification: updated } : { error: 'not_found' };
}

export async function removeCertification(request: OwnerRequest, certificationId: string): Promise<{ ok: true } | { error: CertError; counts?: { employees: number } }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(certificationId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const [ref] = await tx.select({ n: count() }).from(employeeCertification)
      .where(eq(employeeCertification.certificationId, certificationId));
    const employees = ref?.n ?? 0;
    if (employees > 0) return { error: 'referenced' as const, counts: { employees } };

    const [deleted] = await tx.delete(certification)
      .where(and(eq(certification.id, certificationId), eq(certification.businessId, access.businessId)))
      .returning({ id: certification.id });
    return deleted ? { ok: true as const } : { error: 'not_found' as const };
  });
}

export async function listEmployeeCertifications(request: OwnerRequest, certificationId: string): Promise<{ assignments: EmployeeCertificationRow[] } | { error: CertError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(certificationId)) return { error: 'invalid_id' };

  const assignments = await withTenantContext(access.businessId, async (tx) => {
    // Verify the certification belongs to this tenant.
    const [cert] = await tx.select({ id: certification.id }).from(certification)
      .where(and(eq(certification.id, certificationId), eq(certification.businessId, access.businessId)));
    if (!cert) return null;
    // Erased staff (§2.5) keep their certification history in the table but
    // drop out of the operational assignment list.
    return tx.select({
      employeeId: employeeCertification.employeeId,
      certificationId: employeeCertification.certificationId,
      issuedDate: employeeCertification.issuedDate,
    }).from(employeeCertification)
      .innerJoin(employee, and(eq(employee.id, employeeCertification.employeeId), eq(employee.businessId, access.businessId)))
      .where(and(eq(employeeCertification.certificationId, certificationId), isNull(employee.erasedAt)));
  });
  if (assignments === null) return { error: 'not_found' };
  return { assignments };
}

/**
 * What one person holds, for their page: one read instead of one per
 * certification. The tenant scope comes from the join on `certification`,
 * so a foreign employee id finds nothing.
 */
export async function listHeldCertifications(request: OwnerRequest, employeeId: string): Promise<{ held: EmployeeCertificationRow[] } | { error: CertError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'invalid_id' };

  const held = await withTenantContext(access.businessId, (tx) => tx.select({
    employeeId: employeeCertification.employeeId,
    certificationId: employeeCertification.certificationId,
    issuedDate: employeeCertification.issuedDate,
  }).from(employeeCertification)
    .innerJoin(certification, and(eq(certification.id, employeeCertification.certificationId), eq(certification.businessId, access.businessId)))
    .where(eq(employeeCertification.employeeId, employeeId)));
  return { held };
}

/**
 * How many people hold each certification, for the settings list: one read
 * instead of one per certification. Same rows `listEmployeeCertifications`
 * counts — this tenant's certifications, erased staff (§2.5) left out.
 */
export async function countCertificationHolders(request: OwnerRequest): Promise<{ counts: Record<string, number> } | { error: CertError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;

  const rows = await withTenantContext(access.businessId, (tx) => tx.select({ certificationId: employeeCertification.certificationId, n: count() })
    .from(employeeCertification)
    .innerJoin(certification, and(eq(certification.id, employeeCertification.certificationId), eq(certification.businessId, access.businessId)))
    .innerJoin(employee, and(eq(employee.id, employeeCertification.employeeId), eq(employee.businessId, access.businessId)))
    .where(isNull(employee.erasedAt))
    .groupBy(employeeCertification.certificationId));
  return { counts: Object.fromEntries(rows.map((row) => [row.certificationId, row.n])) };
}

export async function assignCertification(request: OwnerRequest, certificationId: string, input: unknown): Promise<{ assignment: EmployeeCertificationRow } | { error: CertError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(certificationId)) return { error: 'invalid_id' };
  const parsed = assignInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    // Both cert and employee must belong to this tenant.
    const [cert] = await tx.select({ id: certification.id }).from(certification)
      .where(and(eq(certification.id, certificationId), eq(certification.businessId, access.businessId)));
    if (!cert) return { error: 'not_found' as const };

    if (!await ownsEmployee(tx, access.businessId, parsed.data.employeeId)) return { error: 'unknown_employee' as const };

    const [row] = await tx.insert(employeeCertification)
      .values({ businessId: access.businessId, employeeId: parsed.data.employeeId, certificationId, issuedDate: parsed.data.issuedDate })
      .onConflictDoUpdate({ target: [employeeCertification.employeeId, employeeCertification.certificationId], set: { issuedDate: parsed.data.issuedDate } })
      .returning({ employeeId: employeeCertification.employeeId, certificationId: employeeCertification.certificationId, issuedDate: employeeCertification.issuedDate });
    return { assignment: row };
  });
}

export async function unassignCertification(request: OwnerRequest, certificationId: string, employeeId: string): Promise<{ ok: true } | { error: CertError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(certificationId) || !uuidPattern.test(employeeId)) return { error: 'invalid_id' };

  return withTenantContext(access.businessId, async (tx) => {
    const [cert] = await tx.select({ id: certification.id }).from(certification)
      .where(and(eq(certification.id, certificationId), eq(certification.businessId, access.businessId)));
    if (!cert) return { error: 'not_found' as const };
    // Erased staff (§2.5): refuse rather than delete the row, which would
    // destroy the certification history erasure deliberately left intact.
    if (!await ownsEmployee(tx, access.businessId, employeeId)) return { error: 'unknown_employee' as const };

    const [deleted] = await tx.delete(employeeCertification)
      .where(and(eq(employeeCertification.certificationId, certificationId), eq(employeeCertification.employeeId, employeeId)))
      .returning({ employeeId: employeeCertification.employeeId });
    return deleted ? { ok: true as const } : { error: 'not_found' as const };
  });
}
