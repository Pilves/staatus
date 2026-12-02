import type { NextRequest } from 'next/server';
import { logAdminFailure } from '@/lib/logging';
import { renderFeed } from '@/modules/scheduling/server/calendar/feed';

/**
 * A calendar app polling one person's private feed (ADR 0031). No session: the
 * token in the path is the authority, and anything that is not a live feed on
 * this host is a plain 404, so a probe learns nothing.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  if (!file.endsWith('.ics')) return new Response('Not found', { status: 404 });
  try {
    const body = await renderFeed(request.headers.get('host'), file.slice(0, -'.ics'.length));
    if (body === null) return new Response('Not found', { status: 404 });
    return new Response(body, {
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'inline; filename="staatus.ics"',
        // Personal data: never kept by a shared cache; the reader revalidates each poll.
        'Cache-Control': 'private, no-cache',
        'X-Robots-Tag': 'noindex',
      },
    });
  } catch {
    logAdminFailure('calendarFeedRead');
    return new Response('Service unavailable', { status: 503 });
  }
}
