import 'next/dist/compiled/server-only';
import { cache } from 'react';
import { pageRequest } from '@/lib/auth/page-request';
import { listOpenShifts } from '@/modules/scheduling/server/open-shifts';
import { listMySwaps } from '@/modules/scheduling/server/swaps';

// The layout's "Swaps & open (n)" count and the page under it read the same
// two lists; `cache` makes that one query each per request, not two.
export const readMySwaps = cache(async () => listMySwaps(await pageRequest()));
export const readOpenShifts = cache(async () => listOpenShifts(await pageRequest()));
