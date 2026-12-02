import { NextResponse, type NextRequest } from 'next/server';
import { logAdminFailure } from '@/lib/logging';
import { employeeAccess } from '@/lib/auth/employee-access';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { apiError, foreignOrigin } from '@/lib/http/owner';
import { MAX_PHOTO_BYTES, readMyPhoto, removeMyPhoto, saveMyPhoto } from '@/lib/people/photo';

const MAX_BODY_BYTES = MAX_PHOTO_BYTES + 4096;
function photoError(error: string) {
  if (error === 'too_large') return authJson({ error }, 413);
  if (error === 'unsupported_type') return authJson({ error }, 415);
  return apiError(error);
}

/** Bound the actual stream, including multipart framing, before parsing it. */
async function upload(request: NextRequest): Promise<{ file: FormDataEntryValue | null } | { error: string }> {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return { error: 'too_large' } as const;
  if (!request.body) return { error: 'invalid_request' } as const;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return { error: 'too_large' } as const;
      }
      chunks.push(value);
    }
  } catch {
    return { error: 'invalid_request' } as const;
  } finally {
    reader.releaseLock();
  }
  try {
    const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': request.headers.get('content-type') ?? '' } }).formData();
    if (form.getAll('photo').length !== 1) return { error: 'invalid_request' } as const;
    return { file: form.get('photo') };
  } catch {
    return { error: 'invalid_request' } as const;
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const access = await employeeAccess(request);
    if ('error' in access) return apiError(access.error);
    const body = await upload(request);
    if ('error' in body) return photoError(body.error);
    const result = await saveMyPhoto(access, body.file);
    return 'error' in result ? photoError(result.error) : authJson(result);
  } catch {
    logAdminFailure('employeePhotoWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function DELETE(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const access = await employeeAccess(request);
    if ('error' in access) return apiError(access.error);
    const result = await removeMyPhoto(access);
    return 'error' in result ? photoError(result.error) : authJson(result);
  } catch {
    logAdminFailure('employeePhotoWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

export async function GET(request: NextRequest) {
  if (foreignOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const access = await employeeAccess(request);
    if ('error' in access) return apiError(access.error);
    const photo = await readMyPhoto(access);
    const version = request.nextUrl.searchParams.get('version');
    if (!photo || (version !== null && version !== photo.sha256.slice(0, 32))) return apiError('not_found');
    return new NextResponse(new Uint8Array(photo.bytes), { headers: {
      'Content-Type': photo.contentType,
      'Content-Length': String(photo.bytes.byteLength),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    } });
  } catch {
    logAdminFailure('employeePhotoRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
