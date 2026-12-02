import type { NextRequest } from 'next/server';
import { listAssignees } from '@/modules/tasks/server/assignees';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** Eligible assignees: `?dueOn=YYYY-MM-DD&dueTime=HH:MM` (accepted for shift ranking). */
export async function GET(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const { projectId } = await params;
    const result = await listAssignees(request, projectId, Object.fromEntries(request.nextUrl.searchParams));
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
