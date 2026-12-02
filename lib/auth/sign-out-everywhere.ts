import { and, eq } from 'drizzle-orm';
import { db, withTenantContext } from '../../db/client';
import { agentAuthorizationCode } from '../../db/schema';
import { forgetUserPushDevices } from '../notifications/push';
import { authorizeIdentity, type AuthHost } from './access';
import { revokeGrantsOfUser } from './agent-token';
import { hashToken, lockBrowserSession, revokeUserSessions, validateSession } from './session';
import { listWorkplaces } from './workplaces';

export type SignOutScope = 'browsers' | 'browsers-and-apps';

export async function signOutEverywhere(token: string, host: AuthHost, scope: SignOutScope): Promise<'signed_out' | 'unauthorized' | 'forbidden'> {
  const identity = await validateSession(token);
  if (!identity) return 'unauthorized';

  return db.transaction(async tx => {
    const account = await lockBrowserSession(tx, identity.id, hashToken(token));
    if (!account) return 'unauthorized';
    if (!await authorizeIdentity(account, host, tx)) return 'forbidden';
    if (scope === 'browsers-and-apps') {
      const workplaces = await listWorkplaces(identity.id, tx);
      for (const { businessId } of workplaces) {
        await withTenantContext(businessId, async tenantTx => {
          // A code exchange locks its authorization code before issuing a grant.
          await tenantTx.delete(agentAuthorizationCode).where(and(
            eq(agentAuthorizationCode.businessId, businessId), eq(agentAuthorizationCode.userId, identity.id),
          ));
          await revokeGrantsOfUser(tenantTx, businessId, identity.id);
          await forgetUserPushDevices(tenantTx, businessId, identity.id);
        }, tx);
      }
    }
    await revokeUserSessions(identity.id, tx);
    return 'signed_out';
  });
}
