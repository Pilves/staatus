import type { NextRequest } from 'next/server';
import { createProject, listProjects } from '@/modules/tasks/server/projects';
import { tasksError } from '@/modules/tasks/server/http';
import { authJson, isSameOrigin, readAuthJson } from '@/lib/auth/http';
import { logAdminFailure } from '@/lib/logging';

/** The projects the caller sees with their counts: `?includeArchived=true` adds the archived ones. */
export async function GET(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const result = await listProjects(request, Object.fromEntries(request.nextUrl.searchParams));
    return 'error' in result ? tasksError(result.error) : authJson(result);
  } catch {
    logAdminFailure('ownerTaskRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}

/** `{ name, locationId | null }`; the default sections are named in the creator's language. */
export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);

  try {
    const body = await readAuthJson(request);
    if ('error' in body) return body.error;
    const locale = request.cookies.get('locale')?.value === 'et' ? 'et' : 'en';
    const result = await createProject(request, body.data, locale);
    return 'error' in result ? tasksError(result.error) : authJson(result, 201);
  } catch {
    logAdminFailure('ownerTaskWrite');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
