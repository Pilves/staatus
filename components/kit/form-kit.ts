'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

export type FormSubmitError = 'invalidRequest' | 'unauthorized' | 'forbidden' | 'notFound'
  | 'nameTaken' | 'unknownLocation' | 'unknownRole' | 'unknownEmployee' | 'overlappingWindow' | 'referenced' | 'erased' | 'periodExists' | 'periodOverlap' | 'notDraft' | 'notPublished' | 'notDeletable'
  | 'alreadyLinked' | 'noEmail'
  | 'swapExists' | 'notEligible' | 'shiftUnavailable' | 'shiftStarted' | 'shiftOverlap' | 'alreadyDecided' | 'claimRestricted' | 'claimCheckUnavailable' | 'colleagueUnavailable' | 'swapRestricted'
  | 'inProgress' | 'windowTooShort' | 'unknownJurisdiction' | 'unavailable'
  | 'attendanceDisabled' | 'entryVoided' | 'entryOpen' | 'invalidRange' | 'periodClosed' | 'periodNotEnded' | 'entriesOpen'
  | 'moduleOff' | 'subscriptionRequired' | 'stale' | 'lastOwner'
  | 'emailTaken' | 'notOwner' | 'changePendingElsewhere';

export * from './form-styles';

const codes: Record<string, FormSubmitError> = {
  name_taken: 'nameTaken', unknown_location: 'unknownLocation', unknown_role: 'unknownRole',
  unknown_employee: 'unknownEmployee', overlapping_window: 'overlappingWindow', referenced: 'referenced', erased: 'erased',
  already_linked: 'alreadyLinked', no_email: 'noEmail',
  period_exists: 'periodExists', period_overlap: 'periodOverlap', not_draft: 'notDraft', not_published: 'notPublished', period_not_draft: 'notDraft', not_deletable: 'notDeletable',
  swap_exists: 'swapExists', not_eligible: 'notEligible',
  shift_unavailable: 'shiftUnavailable', shift_started: 'shiftStarted', shift_overlap: 'shiftOverlap',
  claim_restricted: 'claimRestricted', claim_check_unavailable: 'claimCheckUnavailable', colleague_unavailable: 'colleagueUnavailable', swap_restricted: 'swapRestricted',
  not_pending: 'alreadyDecided', not_accepted: 'alreadyDecided',
  generation_in_progress: 'inProgress', accounting_window_too_short: 'windowTooShort', unknown_jurisdiction: 'unknownJurisdiction',
  attendance_disabled: 'attendanceDisabled', entry_voided: 'entryVoided', entry_open: 'entryOpen', period_closed: 'periodClosed',
  period_not_ended: 'periodNotEnded', entries_open: 'entriesOpen',
  invalid_range: 'invalidRange',
  module_disabled: 'moduleOff', subscription_required: 'subscriptionRequired',
  review_stale: 'stale',
  last_owner: 'lastOwner',
  email_taken: 'emailTaken', not_owner: 'notOwner', change_pending_elsewhere: 'changePendingElsewhere',
};

// One in-flight write per form. The refresh is a background reconciliation;
// the response already carries the write outcome shown by the form.
export function useFormSubmit() {
  const router = useRouter();
  const [requestPending, setRequestPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<FormSubmitError | null>(null);
  // Whatever the failed response carried beyond `error` (e.g. `counts` on a
  // blocked delete, the rules a refused assignment breaks), for a caller that
  // wants to say more than the error code.
  const [errorDetail, setErrorDetail] = useState<Record<string, unknown> | null>(null);
  const submitting = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const pending = requestPending;

  useEffect(() => {
    if (pending) return;
    submitting.current = false;
    if (saved || error) feedback.current?.focus();
  }, [saved, error, pending]);

  // `key` names the record the response carries back; `null` is for a response
  // that is not one keyed record with an id — the generator answers with counts
  // — and then the status alone decides, and `onSuccess` gets the whole body.
  // An async `onSuccess` (a write that follows this one) is awaited inside the
  // pending state and before the refresh; resolving `false` skips the refresh,
  // for a form the refresh would unmount while it still has something to say.
  async function send(endpoint: string, body: unknown, key: string | null, onSuccess?: (record: unknown) => void | boolean | Promise<void | boolean>, method = 'POST') {
    if (submitting.current) return;
    submitting.current = true;
    setRequestPending(true);
    setError(null);
    setErrorDetail(null);
    setSaved(false);
    try {
      const response = await fetch(endpoint, {
        method, credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => null) as Record<string, unknown> | null;
      const record = key === null ? result : result?.[key] as { id?: unknown } | undefined;
      if (response.ok && (key === null || typeof (record as { id?: unknown } | null)?.id === 'string')) {
        setSaved(true);
        if (await onSuccess?.(record) !== false) router.refresh();
      } else {
        const code = typeof result?.error === 'string' ? codes[result.error] : undefined;
        setError(code ?? (response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden'
          : response.status === 404 ? 'notFound' : response.status === 400 ? 'invalidRequest' : 'unavailable'));
        setErrorDetail(result);
      }
    } catch {
      setError('unavailable');
    } finally {
      submitting.current = false;
      setRequestPending(false);
    }
  }

  async function sendDelete(endpoint: string, onSuccess?: (result: unknown) => void) {
    if (submitting.current) return;
    submitting.current = true;
    setRequestPending(true);
    setError(null);
    setErrorDetail(null);
    setSaved(false);
    try {
      const response = await fetch(endpoint, { method: 'DELETE', credentials: 'same-origin' });
      const result = await response.json().catch(() => null) as Record<string, unknown> | null;
      if (response.ok) {
        setSaved(true);
        onSuccess?.(result);
        router.refresh();
      } else {
        const code = typeof result?.error === 'string' ? codes[result.error] : undefined;
        setError(code ?? (response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden'
          : response.status === 404 ? 'notFound' : 'unavailable'));
        setErrorDetail(result);
      }
    } catch {
      setError('unavailable');
    } finally {
      submitting.current = false;
      setRequestPending(false);
    }
  }

  return {
    pending, saved, error, errorDetail, feedback, send, sendDelete,
    clear: () => { setSaved(false); setError(null); setErrorDetail(null); },
  };
}
