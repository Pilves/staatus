import type { NextRequest } from 'next/server';
import { listMyTasks } from '@/modules/tasks/server/my-tasks';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** My open tasks by group, and those completed today. */
export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await listMyTasks(request);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('employeeTaskRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
