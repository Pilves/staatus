import 'next/dist/compiled/server-only';
import { cache } from 'react';
import { pageRequest } from '@/lib/auth/page-request';
import { listMyNotifications } from '@/lib/notifications/inbox';

// The employee layout's unread badge and the notifications page under it read
// the same inbox; `cache` makes that one read per request, not two.
export const readMyNotifications = cache(async () => listMyNotifications(await pageRequest()));
