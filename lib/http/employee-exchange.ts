/** A link to the shift exchange within employee Home, including old bookmarked selections. */
export function employeeExchangeHref(selection: Record<string, string | string[] | undefined> = {}) {
  const params = new URLSearchParams({ view: 'offers' });
  for (const [key, value] of Object.entries(selection)) {
    if (key === 'view' || value === undefined) continue;
    if (Array.isArray(value)) value.forEach(item => params.append(key, item));
    else params.set(key, value);
  }
  return `/employee?${params}${params.has('offer') ? '#offer-shift' : ''}`;
}
