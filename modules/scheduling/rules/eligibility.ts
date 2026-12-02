/**
 * §3.4 step 1: the candidate pool is the employees assigned to the shift's
 * location *and* holding its role. Both links are many-to-many (§3.2), so
 * neither alone is enough — a roaster at Café B is not a barista at Café B.
 *
 * Names the first link missing, or null when there is none, so the shift
 * panel can say why someone is out of the pool with the same rule that
 * `isEligible` applies.
 */
export function ineligibleBecause(
  employee: { locationIds: string[]; roleIds: string[] },
  shift: { locationId: string; roleId: string },
): 'location' | 'role' | null {
  if (!employee.locationIds.includes(shift.locationId)) return 'location';
  if (!employee.roleIds.includes(shift.roleId)) return 'role';
  return null;
}

export function isEligible(
  employee: { locationIds: string[]; roleIds: string[] },
  shift: { locationId: string; roleId: string },
): boolean {
  return ineligibleBecause(employee, shift) === null;
}

/**
 * Someone who has left is in no pool for a shift starting on or after their
 * left date (ADR 0061). Not a reason `ineligibleBecause` names: a manager
 * acknowledges a broken rule and assigns anyway, and nobody assigns this.
 */
export function hasLeftBy(employee: { leftAt?: Date | null }, start: Date): boolean {
  return employee.leftAt != null && start >= employee.leftAt;
}
