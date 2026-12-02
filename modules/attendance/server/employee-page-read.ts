import 'next/dist/compiled/server-only';
import { cache } from 'react';
import { pageRequest } from '@/lib/auth/page-request';
import { getMyToday } from '@/modules/attendance/server/clock';

// The employee layout's attendance action and the home and attendance pages
// under it read the same day; `cache` makes that one read per request, not two.
export const readMyToday = cache(async () => getMyToday(await pageRequest()));
