import { redirect } from 'next/navigation';
import { employeeExchangeHref } from '@/lib/http/employee-exchange';

/** Previously sent notifications and bookmarks can still select a day, month or offer. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(employeeExchangeHref(await searchParams));
}
