import type { NextRequest } from 'next/server';
import { setMyTaskCompleted } from '@/modules/tasks/server/my-tasks';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** `{ completed }`. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { taskId } = await params;
    const result = await setMyTaskCompleted(request, taskId, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('employeeTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
