import type { NextRequest } from 'next/server';
import { addAttachment } from '@/modules/tasks/server/attachments';
import { readUpload, tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { checkAuthRateLimit } from '@/lib/auth/rate-limit';
import { logAdminFailure } from '@/lib/logging';

// Decoding an image is the costly step, and a café's staff share one address.
const UPLOADS_PER_CLIENT = 60;

/** Multipart: `file`, and `eventId` for a file on the caller's own comment (§3d.8). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  const limit = checkAuthRateLimit(request, 'task-attachment', UPLOADS_PER_CLIENT);
  if (!limit.allowed) {
    const response = authJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(limit.retryAfter));
    return response;
  }

  try {
    const body = await readUpload(request);
    if ('error' in body) return tasksError(body.error);
    const { taskId } = await params;
    const result = await addAttachment(request, taskId, body);
    return 'error' in result ? tasksError(result.error) : authJson(result, 201);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
