import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { openRenderScope } from './render-scope';

/**
 * The request a page, layout or server component reads with: one object for the
 * whole render, which is what lets its access checks be reused (ADR 0067).
 *
 * Never call this from a route handler or a server action: writes build a plain
 * request and keep a full check on every read. `tests/page-request-boundary.test.ts`
 * enforces that. If `cache` stops sharing the object, each caller gets its own
 * scope and only loses the reuse.
 */
export const pageRequest = cache(async () => openRenderScope({ headers: await headers(), cookies: await cookies() }));
