import { isReserved } from './reserved';

/**
 * Classification of an incoming host (the project documentation §2.3).
 *
 * Runs on the Edge runtime (middleware) and in Node, so it must stay free of
 * any Node-only import. It only *parses* — resolving a tenant subdomain to a
 * business_id needs the database and therefore lives in the Node layer
 * (`resolver.ts`), never here.
 */
export type HostInfo =
  | { kind: 'tenant'; subdomain: string }
  | { kind: 'admin' }
  | { kind: 'apex' }
  | { kind: 'none' };

/**
 * Parses a `Host` header into a tenant classification.
 *
 * `rootDomain` is the platform's root (e.g. `olek.test`), injected rather than
 * hardcoded so dev (`localhost`) and prod can differ. Unknown or malformed
 * hosts return `{ kind: 'none' }` — the caller must treat that as a 404, never
 * fall through to a default tenant, or traffic for a typo'd host would serve
 * another tenant's shell.
 */
export function parseHost(
  host: string | null | undefined,
  rootDomain: string,
): HostInfo {
  if (!host) return { kind: 'none' };

  // Host is case-insensitive (RFC 9110); strip port and a trailing FQDN dot.
  let name = host.trim().toLowerCase();
  if (name.startsWith('[')) {
    // IPv6 literal, e.g. [::1]:3000 — no tenant.
    return { kind: 'none' };
  }
  name = name.replace(/:\d+$/, '').replace(/\.$/, '');
  if (!name) return { kind: 'none' };

  // Non-domain hosts (bare IPs, `localhost`) are never tenants.
  if (name === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(name)) {
    return { kind: 'apex' };
  }

  const root = rootDomain.trim().toLowerCase().replace(/^\./, '').replace(/\.$/, '');
  if (!root) return { kind: 'none' };

  if (name === root) return { kind: 'apex' };
  if (!name.endsWith(`.${root}`)) return { kind: 'none' };

  const label = name.slice(0, -(root.length + 1));

  // Exactly one label left of the root. Multi-label (`a.b.root`) is not a
  // tenant — reject rather than grabbing the leftmost label.
  if (label.includes('.')) return { kind: 'none' };
  if (!label) return { kind: 'none' };

  if (label === 'admin') return { kind: 'admin' };
  if (label === 'www' || isReserved(label)) return { kind: 'apex' };

  return { kind: 'tenant', subdomain: label };
}
