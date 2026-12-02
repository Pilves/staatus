import { hostOrigin } from '../auth/google';
import { parseHost } from '../tenant/host';

/**
 * The Staatus page a calendar event opens (§3.5), so a tap on a shift in Google
 * leads to where it can be swapped or offered. A bare URL: Google links it, and
 * it needs no translation for a calendar several people with different locales
 * read. Nothing when the worker has no usable root domain.
 */
export function staatusLink(subdomain: string, path: string): string | undefined {
  const root = process.env.APP_ROOT_DOMAIN?.trim().toLowerCase();
  if (!root) return undefined;
  return parseHost(`${subdomain}.${root}`, root).kind === 'tenant' ? `${hostOrigin(subdomain, root)}${path}` : undefined;
}
