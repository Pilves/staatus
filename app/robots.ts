import type { MetadataRoute } from 'next';
import { isIndexedDeployment, siteOrigin } from '@/lib/site';

// The same image serves dev and production; resolve the root at request time.
export const dynamic = 'force-dynamic';

// The public marketing pages are indexable; sign-in, token pages and every
// workspace surface are not. One file serves every host, so the sitemap
// always points at the apex. Off production nothing is indexed, but crawling
// stays allowed: a crawler blocked here never sees the middleware's noindex,
// and dev URLs already in an index would linger there.
export default function robots(): MetadataRoute.Robots {
  const disallow = ['/api', '/login', '/forgot-password', '/reset-password', '/accept-invitation', '/confirm-email', '/join', '/owner', '/employee', '/manager', '/admin', '/kiosk'];
  if (!isIndexedDeployment()) return { rules: { userAgent: '*', allow: '/', disallow } };
  return { rules: { userAgent: '*', allow: '/', disallow }, sitemap: `${siteOrigin()}/sitemap.xml` };
}
