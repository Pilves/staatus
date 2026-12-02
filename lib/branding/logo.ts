import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { withTenantContext } from '../../db/client';
import { business, businessLogo } from '../../db/schema';

/**
 * Tenant logo storage (§2.3). The bytes live in Postgres rather than object
 * storage — ADR 0012. Everything that reads or writes a logo goes through this
 * module, so the S3-compatible adapter that replaces it later changes these
 * three functions and nothing else.
 */

/** §2.4: uploads are validated for type and size before they are stored. */
export const MAX_LOGO_BYTES = 512 * 1024;

/**
 * Length of the `sha256` prefix that ends `business.logo_url`. The serving
 * route is cached `immutable`, so the path has to change whenever the bytes
 * do; 128 bits of digest is far past any accidental collision.
 */
const HASH_LENGTH = 32;

export type LogoErrorCode = 'invalid_request' | 'unsupported_type' | 'too_large' | 'not_found';
export type LogoWriteResult = { logoUrl: string | null } | { error: LogoErrorCode };
export type StoredLogo = { contentType: string; bytes: Buffer; sha256: string };

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte);
}

/**
 * Content type sniffed from the leading bytes, or null when the upload is not
 * one of the three raster formats we serve.
 *
 * The declared `type` on the multipart part is attacker-controlled, so it is
 * never trusted. SVG is deliberately absent: it is XML, it can carry script and
 * external references, and it would run on the tenant's own origin — a stored
 * XSS in the header of every page. Raster only.
 */
function sniffLogoType(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  // RIFF container with a WEBP fourcc at offset 8; the four bytes between are
  // the chunk length, which says nothing about the format.
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
      startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  return null;
}

/** The path `business.logo_url` holds for a logo with this digest. */
function logoPath(sha256: string): string {
  return `/api/tenant/logo/${sha256.slice(0, HASH_LENGTH)}`;
}

/** True when a request path segment addresses exactly these stored bytes. */
export function logoHashMatches(sha256: string, hash: string): boolean {
  return hash.length === HASH_LENGTH && hash === sha256.slice(0, HASH_LENGTH);
}

/**
 * Validates and stores one logo, then points `business.logo_url` at it. Both
 * writes share a transaction, so the URL can never name bytes that are not
 * there.
 */
export async function saveLogo(businessId: string, file: unknown): Promise<LogoWriteResult> {
  if (!(file instanceof File) || file.size === 0) return { error: 'invalid_request' };
  if (file.size > MAX_LOGO_BYTES) return { error: 'too_large' };

  const bytes = Buffer.from(await file.arrayBuffer());
  // `size` is what the browser declared; the body is what arrived.
  if (bytes.byteLength > MAX_LOGO_BYTES) return { error: 'too_large' };
  const contentType = sniffLogoType(bytes);
  if (!contentType) return { error: 'unsupported_type' };

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const logoUrl = logoPath(sha256);

  return withTenantContext(businessId, async (tx) => {
    // Keep the parent present until the logo write commits.
    const [tenant] = await tx.select({ id: business.id }).from(business)
      .where(eq(business.id, businessId)).for('key share');
    if (!tenant) return { error: 'not_found' as const };

    await tx.insert(businessLogo).values({ businessId, contentType, bytes, sha256 })
      .onConflictDoUpdate({
        target: businessLogo.businessId,
        set: { contentType, bytes, sha256, updatedAt: new Date() },
      });
    await tx.update(business).set({ logoUrl, updatedAt: new Date() })
      .where(eq(business.id, businessId));
    return { logoUrl };
  });
}

/** Drops the bytes and clears `business.logo_url`. Idempotent. */
export async function removeLogo(businessId: string): Promise<LogoWriteResult> {
  return withTenantContext(businessId, async (tx) => {
    const [tenant] = await tx.select({ id: business.id }).from(business)
      .where(eq(business.id, businessId)).for('key share');
    if (!tenant) return { error: 'not_found' as const };

    await tx.delete(businessLogo).where(eq(businessLogo.businessId, businessId));
    await tx.update(business).set({ logoUrl: null, updatedAt: new Date() })
      .where(eq(business.id, businessId));
    return { logoUrl: null };
  });
}

/** The stored bytes for one tenant, or null when that tenant has no logo. */
export async function readLogo(businessId: string): Promise<StoredLogo | null> {
  return withTenantContext(businessId, async (tx) => {
    const [row] = await tx.select({
      contentType: businessLogo.contentType,
      bytes: businessLogo.bytes,
      sha256: businessLogo.sha256,
    }).from(businessLogo).where(eq(businessLogo.businessId, businessId));
    return row ?? null;
  });
}
