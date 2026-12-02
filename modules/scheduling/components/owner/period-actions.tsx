'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { buttonClass, secondaryButtonClass, useFormSubmit } from '../../../../components/kit/form-kit';

/**
 * The period page's one link to the venue calendar, plus the retry for a failed
 * calendar sync. Generating, publishing and clearing happen in the calendar
 * workspace (`calendar-workspace.tsx`), not here.
 */
export function PeriodActions({
  periodId,
  status,
  calendarFailed,
  calendarHref,
}: {
  periodId: string;
  status: 'idle' | 'generating' | 'draft' | 'published' | 'superseded';
  calendarFailed: boolean;
  calendarHref: string;
}) {
  const t = useTranslations('OwnerPeriodActions');
  const navigation = useTranslations('OwnerNav');
  const { pending, error, send } = useFormSubmit();
  const [queued, setQueued] = useState(false);

  async function retry() {
    setQueued(false);
    await send(`/api/owner/periods/${encodeURIComponent(periodId)}/calendar/retry`, {}, null, () => setQueued(true));
  }

  return <div className="flex flex-wrap items-center gap-2">
    <Link href={calendarHref} className={buttonClass}>{navigation('schedule')}</Link>
    {status === 'published' && calendarFailed && <button type="button" disabled={pending} onClick={retry} className={secondaryButtonClass}>{t('calendarRetry')}</button>}
    {error && <p role="alert">{t('calendarRetryError')}</p>}
    {queued && <p role="status">{t('calendarRetryQueued')}</p>}
  </div>;
}
