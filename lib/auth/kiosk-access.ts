import { sql } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import { requireModuleAccess } from '../modules/access';
import { kioskCookieName } from './http';
import { hashToken, isValidToken } from './session';
import type { OwnerRequest } from './owner-access';
import { parseHost } from '../tenant/host';
import { resolveBusinessId } from '../tenant/resolver';

export type KioskAccessError =
  | 'not_found'
  /** No kiosk cookie, or one no device row matches: this device is not a kiosk here. */
  | 'unauthorized'
  /** The device row exists and an owner revoked it. */
  | 'revoked'
  | 'attendance_disabled'
  | 'subscription_required';

export type KioskIdentity = { businessId: string; locationId: string; deviceId: string };

/**
 * Device authority for one tenant host (attendance §3b.4). The third authority
 * path beside `tenantStaffAccess` and `employeeAccess`, and the narrowest: it
 * identifies a *tablet*, not a person, and what it returns is enough to list
 * one location's people and clock one of them in or out — nothing else, and
 * never a user session.
 *
 * The actual host is reparsed and the digest looked up under that tenant's
 * context on every call, so a cookie minted for another tenant finds no row
 * here even when presented on this host, and a revoked device is refused the
 * moment the owner revokes it.
 */
export async function kioskAccess(
  request: OwnerRequest,
): Promise<KioskIdentity | { error: KioskAccessError }> {
  const host = parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '');
  if (host.kind !== 'tenant') return { error: 'not_found' };
  const businessId = await resolveBusinessId(host.subdomain);
  if (!businessId) return { error: 'not_found' };

  const token = request.cookies.get(kioskCookieName())?.value;
  if (!token || !isValidToken(token)) return { error: 'unauthorized' };

  return withTenantContext(businessId, async (tx) => {
    const { rows } = await tx.execute(sql`
      select id, location_id, revoked_at
      from attendance.kiosk_device
      where business_id = ${businessId} and token_hash = ${hashToken(token)}
    `);
    const device = rows[0];
    if (!device) return { error: 'unauthorized' as const };
    if (device.revoked_at !== null) return { error: 'revoked' as const };

    const denied = requireModuleAccess('attendance');
    if (denied) {
      return { error: 'attendance_disabled' as const };
    }

    // "Last seen" for the device list, written at most once a minute so a
    // busy door does not turn every read into a write.
    await tx.execute(sql`
      update attendance.kiosk_device
      set last_seen_at = now()
      where id = ${device.id} and business_id = ${businessId}
        and (last_seen_at is null or last_seen_at < now() - interval '1 minute')
    `);

    return { businessId, locationId: String(device.location_id), deviceId: String(device.id) };
  });
}
