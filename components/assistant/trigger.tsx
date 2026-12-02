import { pageRequest } from '@/lib/auth/page-request';
import { assistantEnabled } from '@/lib/assistant/config';
import { tenantStaffAccess } from '@/lib/auth/tenant-access';
import { AssistantPanel } from './panel';

/**
 * The shell's Ask Staatus button: nothing at all unless
 * `ANTHROPIC_API_KEY` is set and the signed-in person is an owner or a
 * location manager on this tenant host. Employees get no trigger, because
 * the assistant's tools are the staff catalog. A server component, so the
 * decision never reaches the browser; the panel is the one client leaf.
 */
export async function AssistantTrigger({ mobileQuick = false }: { mobileQuick?: boolean } = {}) {
  if (!assistantEnabled()) return null;
  try {
    const access = await tenantStaffAccess(await pageRequest());
    if ('error' in access) return null;
  } catch {
    // A failed read only drops the button; the page itself still renders.
    return null;
  }
  return <AssistantPanel mobileQuick={mobileQuick} />;
}
