'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { setMonthDialPreference, useMonthDialPreference } from '@/lib/calendar/month-dial-preference';

export function MonthDialSetting() {
  const t = useTranslations('MonthDialSetting');
  const enabled = useMonthDialPreference();
  const [failed, setFailed] = useState(false);
  return <div className="py-4">
    <label className="flex min-h-11 cursor-pointer items-start gap-3">
      <input type="checkbox" checked={enabled} onChange={event => setFailed(!setMonthDialPreference(event.target.checked))}
        className="mt-1 size-4 shrink-0 accent-[var(--accent)]" />
      <span><span className="block text-base font-medium">{t('label')}</span>
        <span className="block text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('help')}</span></span>
    </label>
    {failed && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{t('failed')}</p>}
  </div>;
}
