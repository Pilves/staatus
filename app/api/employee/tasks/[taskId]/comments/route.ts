import type { NextRequest } from 'next/server';
import { addMyComment } from '@/modules/tasks/server/my-tasks';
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
    const result = await addMyComment(request, taskId, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result, 201);
  } catch {
    logAdminFailure('employeeTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
