import type { NextRequest } from 'next/server';
import { authJson } from '@/lib/auth/http';
import { apiError, foreignOrigin } from '@/lib/http/owner';
import { logAdminFailure } from '@/lib/logging';
import { readEmployeeContact } from '@/lib/people/contact';

export async function GET(request: NextRequest, { params }: { params: Promise<{ employeeId: string }> }) {
  if (foreignOrigin(request)) return authJson({ error: 'invalid_origin' }, 403);
  try {
    const result = await readEmployeeContact(request, (await params).employeeId);
    return 'error' in result ? apiError(result.error) : authJson(result);
  } catch {
    logAdminFailure('employeeContactRead');
    return authJson({ error: 'service_unavailable' }, 503);
  }
}
