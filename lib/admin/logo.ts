import { removeLogo, saveLogo, type LogoErrorCode } from '../branding/logo';
import { adminAccessError, type AdminRequest } from './businesses';

type LogoResult =
  | { businessId: string; logoUrl: string | null }
  | { error: LogoErrorCode | 'invalid_business_id' | 'unauthorized' | 'forbidden' };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function setBusinessLogo(
  request: AdminRequest,
  businessId: string,
  file: unknown,
): Promise<LogoResult> {
  const error = await adminAccessError(request);
  if (error) return { error };
  if (!uuidPattern.test(businessId)) return { error: 'invalid_business_id' };

  const result = await saveLogo(businessId, file);
  return 'error' in result ? result : { businessId, logoUrl: result.logoUrl };
}

export async function clearBusinessLogo(request: AdminRequest, businessId: string): Promise<LogoResult> {
  const error = await adminAccessError(request);
  if (error) return { error };
  if (!uuidPattern.test(businessId)) return { error: 'invalid_business_id' };

  const result = await removeLogo(businessId);
  return 'error' in result ? result : { businessId, logoUrl: result.logoUrl };
}
