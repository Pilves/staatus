import type { NextRequest } from 'next/server';
import { setMyChecklistItemDone } from '@/modules/tasks/server/my-tasks';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** `{ done }`. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { itemId } = await params;
    const result = await setMyChecklistItemDone(request, itemId, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('employeeTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
