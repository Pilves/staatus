import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getRequestTenantContext } from '../tenant/context';
import { authorizeIdentity, authorizeRequest } from './access';
import { sessionCookieName } from './http';
import { pageRequest } from './page-request';
import { requestIdentity, validateSession } from './session';

export type PageRole = 'admin' | 'owner' | 'location_manager' | 'employee';

export function getWorkspacePath(role: PageRole) {
  return { admin: '/admin', owner: '/owner', location_manager: '/manager', employee: '/employee' }[role];
}

// Each request rechecks revocation and membership; one render reads them once (ADR 0067).
export async function requirePageAccess(roles?: readonly PageRole[]) {
  const host = await getRequestTenantContext();
  const request = await pageRequest();
  const user = await requestIdentity(request);
  if (!user) redirect('/login');

  const access = await authorizeRequest(request, user, host);
  if (!access) return null;
  const role: PageRole = access.kind === 'admin' ? 'admin' : access.role;
  if (roles && !roles.includes(role)) return null;

  return { user, access, role };
}

/** Where a visitor already signed in on this host belongs; null without a session or a membership here. */
export async function signedInWorkspacePath() {
  const host = await getRequestTenantContext();
  const token = (await cookies()).get(sessionCookieName())?.value;
  const user = token ? await validateSession(token) : null;
  const access = user ? await authorizeIdentity(user, host) : null;
  return access ? getWorkspacePath(access.kind === 'admin' ? 'admin' : access.role) : null;
}
