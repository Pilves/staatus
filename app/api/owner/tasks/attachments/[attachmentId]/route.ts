import { NextResponse, type NextRequest } from 'next/server';
import { ATTACHMENT_CSP } from '@/modules/tasks/attachment-limits';
import { readAttachment, removeAttachment } from '@/modules/tasks/server/attachments';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** RFC 6266: an ASCII fallback for old clients and the UTF-8 name in `filename*`. */
function download(name: string): string {
  const file = /\.pdf$/i.test(name) ? name : `${name}.pdf`;
  const fallback = file.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(file).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * The file, to staff who can see its task's project, rechecked on every
 * request. Private and never cached; an image inline as its stored WebP, a PDF
 * only ever as a download, so it is never rendered on this origin.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ attachmentId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { attachmentId } = await params;
    const result = await readAttachment(request, attachmentId, request.nextUrl.searchParams.get('v'));
    if ('error' in result) return tasksError(result.error);
    return new NextResponse(new Uint8Array(result.bytes), { headers: {
      'Content-Type': result.contentType,
      'Content-Length': String(result.bytes.byteLength),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': ATTACHMENT_CSP,
      'Cross-Origin-Resource-Policy': 'same-origin',
      ...(result.kind === 'pdf' ? { 'Content-Disposition': download(result.name) } : {}),
    } });
  } catch {
    logAdminFailure('ownerTaskRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** Removes the file's bytes; the feed keeps its name (§3d.8). */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ attachmentId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { attachmentId } = await params;
    const result = await removeAttachment(request, attachmentId);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
