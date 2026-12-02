'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { CalendarBlank, Users, Plus, DotsThree, UserPlus, Coins, GearSix, Monitor, ChatCircle, Sparkle, House, UserCircle, ListChecks } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { MobileMenuLink, MobileSheet } from './mobile-sheet';
import type { OwnerNavItem } from './owner-nav';

const glyphs = { schedule: CalendarBlank, people: Users, payroll: Coins, settings: GearSix, attendance: Monitor, tasks: ListChecks, messages: ChatCircle, overview: House, myShifts: UserCircle };
// The bar keeps its 56px height: a 32px pill and a 16px label line fit inside it.
const control = 'group flex min-h-14 min-w-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-zinc-600 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent aria-[current=page]:text-zinc-950 data-[current=true]:text-zinc-950 dark:text-zinc-400 dark:aria-[current=page]:text-zinc-50 dark:data-[current=true]:text-zinc-50';
const pill = 'inline-flex h-8 w-14 items-center justify-center rounded-full group-aria-[current=page]:bg-accent/10 group-aria-[current=page]:text-accent group-data-[current=true]:bg-accent/10 group-data-[current=true]:text-accent';
const caption = 'max-w-full px-0.5 text-center text-xs leading-4 group-aria-[current=page]:font-medium group-data-[current=true]:font-medium';

export function OwnerMobileNav({ items, assistant }: { items: OwnerNavItem[]; assistant: boolean }) {
  const t = useTranslations('OwnerMobile'), labels = useTranslations('OwnerNav'), ask = useTranslations('Assistant');
  const pathname = usePathname(), params = useSearchParams();
  const current = (item: OwnerNavItem) => [item.href, ...(item.also ?? [])].some(path => pathname === path || pathname.startsWith(path + '/'));
  const direct = items.filter(item => item.key === 'schedule' || item.key === 'people');
  const rest = items.filter(item => !direct.includes(item));
  const query = new URLSearchParams(params); query.set('ask', '1');
  const actions = items.filter(item => item.key === 'messages');
  return <nav aria-label={t('navigation')} className="fixed inset-x-0 bottom-0 z-20 border-t border-zinc-200 bg-zinc-50 px-2 pb-[env(safe-area-inset-bottom)] sm:hidden dark:border-zinc-800 dark:bg-zinc-950" data-owner-mobile-nav>
    <div className="flex">
      {direct.map(item => { const Glyph = glyphs[item.key]; return <Link key={item.key} href={item.href} aria-current={current(item) ? 'page' : undefined} className={control}><span className={pill}><Glyph size={23} {...icon} /></span><span className={caption}>{labels(item.key)}</span></Link>; })}
      <MobileSheet title={t('quickActions')} labelled triggerClassName={control} trigger={<><span className={pill}><Plus size={24} {...icon} /></span><span className={caption}>{t('actions')}</span></>}>
        {close => <>
          {assistant && <MobileMenuLink href={`${pathname}?${query}`} label={ask('title')} glyph={<Sparkle size={22} {...icon} />} close={close} />}
          {items.some(item => item.key === 'people') && <MobileMenuLink href="/owner/employees?add=1" label={t('addPerson')} glyph={<UserPlus size={22} {...icon} />} close={close} />}
          {actions.map(item => <MobileMenuLink key={item.key} href={item.href} label={t('messageTeam')} glyph={<ChatCircle size={22} {...icon} />} close={close} />)}
          {!assistant && !actions.length && !items.some(item => item.key === 'people') && <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('noActions')}</p>}
        </>}
      </MobileSheet>
      <MobileSheet title={t('modules')} labelled triggerClassName={control} current={rest.some(current)} trigger={<><span className={pill}><DotsThree size={23} {...icon} /></span><span className={caption}>{t('modules')}</span></>}>
        {close => <>{items.map(item => { const Glyph = glyphs[item.key]; return <MobileMenuLink key={item.key} href={item.href} label={labels(item.key)} glyph={<Glyph size={22} {...icon} />} current={current(item)} close={close} />; })}</>}
      </MobileSheet>
    </div>
  </nav>;
}
