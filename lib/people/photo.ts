import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import sharp from 'sharp';
import { withTenantContext } from '../../db/client';
import { employee, employeePhoto, membership } from '../../db/schema';
import type { Tx } from '../../db/tx';
import type { EmployeeIdentity } from '../auth/employee-access';

export const MAX_PHOTO_BYTES = 512 * 1024;
const MAX_PIXELS = 16 * 1024 * 1024;
export type PhotoError = 'invalid_request' | 'unsupported_type' | 'too_large' | 'invalid_image' | 'forbidden';
export type StoredPhoto = { contentType: string; bytes: Buffer; sha256: string };
type PhotoResult = { photoUrl: string | null } | { error: PhotoError };

function photoUrl(hash: string): string {
  return `/api/employee/me/photo?version=${hash.slice(0, 32)}`;
}

/** Recheck authority under locks: an upload decoded before erasure cannot restore it. */
async function lockEmployee(tx: Tx, access: EmployeeIdentity): Promise<boolean> {
  const [person] = await tx.select({ id: employee.id }).from(employee).where(and(
    eq(employee.businessId, access.businessId), eq(employee.id, access.employeeId),
    eq(employee.userId, access.userId), isNull(employee.erasedAt),
  )).for('update');
  if (!person) return false;
  const [member] = await tx.select({ userId: membership.userId }).from(membership).where(and(
    eq(membership.businessId, access.businessId), eq(membership.userId, access.userId),
  )).for('share');
  return Boolean(member);
}

/** PNG animation is not reported by every libvips build; inspect its chunk types too. */
function animatedPng(bytes: Buffer): boolean {
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (type === 'acTL') return true;
    if (length > bytes.length - offset - 12) break;
    offset += length + 12;
  }
  return false;
}

export async function saveMyPhoto(access: EmployeeIdentity, file: unknown): Promise<PhotoResult> {
  if (!(file instanceof File) || file.size === 0) return { error: 'invalid_request' };
  if (file.size > MAX_PHOTO_BYTES) return { error: 'too_large' };
  const input = Buffer.from(await file.arrayBuffer());
  if (input.length > MAX_PHOTO_BYTES) return { error: 'too_large' };
  // Identify raster types before invoking a decoder; XML/SVG never reaches it.
  const png = input.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg = input[0] === 255 && input[1] === 216 && input[2] === 255;
  const webp = input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP';
  if (!png && !jpeg && !webp) return { error: 'unsupported_type' };
  let bytes: Buffer;
  try {
    const image = sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'warning' });
    const metadata = await image.metadata();
    if (!metadata.width || !metadata.height || (metadata.pages ?? 1) > 1 ||
        (png && animatedPng(input)) || !['png', 'jpeg', 'webp'].includes(metadata.format ?? '')) {
      return { error: 'invalid_image' };
    }
    // Client crops are square already. Auto-orient uncropped direct API uploads,
    // then produce fixed-size pixels with no EXIF, location or other metadata.
    bytes = await image.rotate().resize(256, 256, { fit: 'cover', position: 'centre' }).png({ compressionLevel: 9 }).toBuffer();
  } catch {
    return { error: 'invalid_image' };
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return withTenantContext(access.businessId, async (tx) => {
    if (!await lockEmployee(tx, access)) return { error: 'forbidden' };
    await tx.insert(employeePhoto).values({ businessId: access.businessId, employeeId: access.employeeId, contentType: 'image/png', bytes, sha256 })
      .onConflictDoUpdate({ target: [employeePhoto.businessId, employeePhoto.employeeId], set: { contentType: 'image/png', bytes, sha256, updatedAt: new Date() } });
    return { photoUrl: photoUrl(sha256) };
  });
}

export async function removeMyPhoto(access: EmployeeIdentity): Promise<PhotoResult> {
  return withTenantContext(access.businessId, async (tx) => {
    if (!await lockEmployee(tx, access)) return { error: 'forbidden' };
    await tx.delete(employeePhoto).where(and(eq(employeePhoto.businessId, access.businessId), eq(employeePhoto.employeeId, access.employeeId)));
    return { photoUrl: null };
  });
}

/** Internal server read: callers must have established the employee identity. */
export async function readMyPhotoUrl(businessId: string, employeeId: string): Promise<string | null> {
  return withTenantContext(businessId, async (tx) => {
    const [row] = await tx.select({ sha256: employeePhoto.sha256 }).from(employeePhoto)
      .innerJoin(employee, and(eq(employee.id, employeePhoto.employeeId), eq(employee.businessId, employeePhoto.businessId)))
      .where(and(eq(employeePhoto.businessId, businessId), eq(employeePhoto.employeeId, employeeId), isNull(employee.erasedAt)));
    return row ? photoUrl(row.sha256) : null;
  });
}

export async function readMyPhoto(access: EmployeeIdentity): Promise<StoredPhoto | null> {
  return withTenantContext(access.businessId, async (tx) => {
    if (!await lockEmployee(tx, access)) return null;
    const [row] = await tx.select({ bytes: employeePhoto.bytes, contentType: employeePhoto.contentType, sha256: employeePhoto.sha256 }).from(employeePhoto)
      .where(and(eq(employeePhoto.businessId, access.businessId), eq(employeePhoto.employeeId, access.employeeId)));
    return row ?? null;
  });
}
