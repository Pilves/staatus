import { sql } from 'drizzle-orm';
import type { withTenantContext } from '../../db/client';
import type { ModuleId } from '../../lib/modules/catalog';

type Client = { withTenantContext: typeof withTenantContext };

/** Represents a workspace with a historical module grant. A new workspace needs no grant. */
export async function grantModuleAccess(
  client: Client,
  businessId: string,
  moduleName: ModuleId = 'scheduling',
) {
  await client.withTenantContext(businessId, async (tx) => {
    await tx.execute(sql`
      insert into public.business_modules (business_id, module_name)
      values (${businessId}, ${moduleName}::public.module_name)
      on conflict do nothing
    `);
  });
}
