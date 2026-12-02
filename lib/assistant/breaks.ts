import type { OwnerRequest } from '@/lib/auth/tenant-access';
import type { Operation } from '@/lib/operations/catalog';
import { previewRetime, type DraftWarning } from '@/modules/scheduling/server/draft';
import { precheckShift } from '@/modules/scheduling/server/precheck-read';

/**
 * The rules a proposed write would break, read when it is proposed, so the
 * confirmation card names them ("Assign anyway — breaks: …") and confirming
 * acknowledges exactly those. Null for a write that takes no
 * acknowledgement. Rules that cannot be read are an empty list: the write then
 * refuses any break and names it, as a first attempt in the shift panel does.
 */
export async function proposalBreaks(
  request: OwnerRequest,
  operation: Operation,
  input: Record<string, unknown>,
): Promise<DraftWarning[] | null> {
  const periodId = String(input.periodId), shiftId = String(input.shiftId);
  if (operation.name === 'shifts.assign') {
    const read = await precheckShift(request, periodId, shiftId);
    return 'precheck' in read ? read.precheck.rules[String(input.employeeId)] ?? [] : [];
  }
  if (operation.name === 'shifts.retime') {
    const read = await previewRetime(request, periodId, shiftId, { startsAt: input.startsAt, endsAt: input.endsAt });
    return 'warnings' in read ? read.warnings : [];
  }
  return null;
}
