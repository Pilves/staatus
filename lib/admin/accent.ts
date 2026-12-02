import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client';
import { business } from '../../db/schema';
import { deriveAccent } from '../theme/accent';
import { adminAccessError, type AdminRequest, type BusinessSummary } from './businesses';

type AccentResult =
  | { business: BusinessSummary; accent: { source: string; light: { accent: string; on: string }; dark: { accent: string; on: string } } }
  | { error: 'invalid_business_id' | 'invalid_request' | 'invalid_hex' | 'not_found' | 'unauthorized' | 'forbidden' };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const accentInput = z.object({ accentColor: z.string().min(1).max(7) }).strict();
const businessColumns = { id: business.id, name: business.name, subdomain: business.subdomain };

export async function setBusinessAccent(
  request: AdminRequest,
  businessId: string,
  input: unknown,
): Promise<AccentResult> {
  const error = await adminAccessError(request);
  if (error) return { error };
  if (!uuidPattern.test(businessId)) return { error: 'invalid_business_id' };
  const parsed = accentInput.safeParse(input);
  if (!parsed.success) return { error: 'invalid_request' };

  const derived = deriveAccent(parsed.data.accentColor);
  if (!derived.ok) return { error: 'invalid_hex' };

  // `business` has no RLS (tenant root, §2.1). Current platform authority is
  // checked above; UPDATE limited by the primary key rules out cross-tenant writes.
  const [updated] = await db
    .update(business)
    .set({ accentColor: derived.palette.source, updatedAt: new Date() })
    .where(eq(business.id, businessId))
    .returning(businessColumns);
  if (!updated) return { error: 'not_found' };

  return {
    business: updated,
    accent: {
      source: derived.palette.source,
      light: { accent: derived.palette.light.accent, on: derived.palette.light.on },
      dark: { accent: derived.palette.dark.accent, on: derived.palette.dark.on },
    },
  };
}
