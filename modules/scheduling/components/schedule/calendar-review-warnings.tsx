'use client';

import { useTranslations } from 'next-intl';
import type { BrokenRule } from '../../rules/precheck';

/** Review reasons use the server's rule names directly, without grid-key aliases. */
export function CalendarReviewWarnings({ rules }: { rules: BrokenRule[] }) {
  const t = useTranslations('CalendarReviewWarnings');
  return <>{rules.map(rule => t(rule)).join(', ')}</>;
}
