import type { NextRequest } from 'next/server';
import { addComment } from '@/modules/tasks/server/tasks';
import { tasksError, TASK_BODY_BYTES } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** `{ body }`. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request, TASK_BODY_BYTES);
    if ('error' in body) return body.error;
    const { taskId } = await params;
    const result = await addComment(request, taskId, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result, 201);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
