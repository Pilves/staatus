import Link from 'next/link';
import { ArrowsLeftRight, CalendarBlank } from '@phosphor-icons/react/dist/ssr';
import { getTranslations } from 'next-intl/server';
import { icon } from '@/components/icon';
import { employeeExchangeHref } from '@/lib/http/employee-exchange';

export async function HomeViews({ exchange = false }: { exchange?: boolean }) {
  const t = await getTranslations('EmployeeSwaps');
  const portal = await getTranslations('EmployeePortal');
  const items = [
    { id: undefined, href: '/employee', label: t('myShifts'), Glyph: CalendarBlank, active: !exchange },
    { id: 'employee-exchange-view', href: employeeExchangeHref(), label: t('title'), Glyph: ArrowsLeftRight, active: exchange },
  ];
  return <nav aria-label={portal('navHome')} className="mb-6 flex w-fit max-w-full gap-1 rounded-[var(--native-radius-medium)] bg-zinc-100 p-1 dark:bg-zinc-800">
    {items.map(({ id, href, label, Glyph, active }) => <Link key={href} id={id} href={href} prefetch={false} aria-current={active ? 'page' : undefined}
      className="inline-flex min-h-11 items-center gap-2 rounded-[var(--native-radius-small)] px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-[current=page]:bg-zinc-50 aria-[current=page]:font-medium dark:aria-[current=page]:bg-zinc-950">
      <Glyph size={18} {...icon} />{label}
    </Link>)}
  </nav>;
}
