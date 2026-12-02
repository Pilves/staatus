import { headers } from 'next/headers';
import { notFound, permanentRedirect } from 'next/navigation';

export default async function PromoPage() {
  if ((await headers()).get('x-tenant-kind') !== 'apex') notFound();
  permanentRedirect('/');
}
