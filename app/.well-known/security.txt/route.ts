import { supportEmail } from '@/lib/site';

// The contact follows the deployment's support address; resolve it per request.
export const dynamic = 'force-dynamic';

/** RFC 9116 security.txt, served on every host as the static file was. */
export function GET() {
  const body = [
    `Contact: mailto:${supportEmail()}`,
    'Expires: 2027-09-30T00:00:00.000Z',
    'Preferred-Languages: en, et',
    '',
  ].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
