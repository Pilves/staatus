/**
 * Reserved subdomains tenants cannot claim
 * (the project documentation §2.3, AGENTS.md
 * "Subdomain / tenant routing"). Enforced on subdomain save.
 */
const RESERVED = new Set([
  'admin',
  'api',
  'www',
  'app',
  'mail',
  'static',
  'assets',
  'health',
  'status',
  'platform',
]);

export function isReserved(subdomain: string): boolean {
  return RESERVED.has(subdomain.toLowerCase());
}

export { RESERVED };
