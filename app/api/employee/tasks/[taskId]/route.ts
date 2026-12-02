import type { NextRequest } from 'next/server';
import { getMyTask } from '@/modules/tasks/server/my-tasks';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** One of my tasks with its checklist and feed. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { taskId } = await params;
    const result = await getMyTask(request, taskId);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('employeeTaskRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
