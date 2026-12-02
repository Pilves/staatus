import { NextResponse, type NextRequest } from 'next/server';
import { authJson } from '@/lib/auth/http';
import { apiError, foreignOrigin } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { readEmployeeContactPhoto } from '@/lib/people/contact';

export async function GET(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (foreignOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const result = await readEmployeeContactPhoto(request, (await params).employeeId);
    if ('error' in result) return apiError(result.error);
    const photo = result.photo, version = request.nextUrl.searchParams.get('version');
    if (version !== null && version !== photo.sha256.slice(0, 32)) return apiError('not_found');
    return new NextResponse(new Uint8Array(photo.bytes), { headers: {
      'Content-Type': photo.contentType, 'Content-Length': String(photo.bytes.byteLength),
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    } });
  } catch {
    logAdminFailure('employeeContactPhotoRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
