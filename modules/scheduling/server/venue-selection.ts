/** Preference and deep links choose only among the caller's authorised venues. */
export function selectedVenue(value: string | undefined, allowed: string[], remembered?: string) {
  if (value && allowed.includes(value)) return value;
  // Accept the first authorised choice from the old multiselect cookie as well.
  return remembered?.split(',').find(id => allowed.includes(id)) ?? allowed[0] ?? null;
}
