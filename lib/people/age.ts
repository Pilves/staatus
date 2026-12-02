/** Age in whole years on `at`, from an ISO date of birth; null when unknown or malformed. */
export function ageAt(dateOfBirth: string | null, at: Date): number | null {
  if (!dateOfBirth) return null;
  const dob = new Date(`${dateOfBirth}T00:00:00Z`);
  if (Number.isNaN(dob.getTime())) return null;
  const year = at.getUTCFullYear();
  const birthday = Date.UTC(year, dob.getUTCMonth(), dob.getUTCDate());
  return year - dob.getUTCFullYear() - (at.getTime() < birthday ? 1 : 0);
}
