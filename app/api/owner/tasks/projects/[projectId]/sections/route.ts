import type { NextRequest } from 'next/server';
import { createSection } from '@/modules/tasks/server/sections';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** `{ name, index? }`. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const { projectId } = await params;
    const result = await createSection(request, projectId, body.data);
    return 'error' in result ? tasksError(result.error) : authJson(result, 201);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
