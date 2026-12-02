'use client';

import { useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Buildings, CaretDown, Globe, SignOut, UserCircle } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { Menu } from '@/components/kit/menu';
import { signOut, switchWorkplace } from './account-actions';
import { MobileSheet, mobileRowClass, mobileTileClass } from './mobile-sheet';

const locales = ['et', 'en'] as const;

export type WorkplaceItem = { businessId: string; name: string; current: boolean };

/**
 * Account actions stay together; the adjacent flag opens the language choices.
 */
export function AccountMenu({
  setLocale,
  workplaces = [],
  settingsHref,
  scheduleHref,
  employeeHref,
  email,
  mobile = false,
}: {
  setLocale: (form: FormData) => Promise<void>;
  workplaces?: WorkplaceItem[];
  settingsHref?: string;
  scheduleHref?: string;
  employeeHref?: string;
  /** The signed-in address, shown above the items so a shared device says whose session it is. */
  email?: string;
  mobile?: boolean;
}) {
  const t = useTranslations('Shell');
  const view = useTranslations('VisualReviewFollowup');
  const names = useTranslations('LocaleSwitcher');
  const settingsLabel = settingsHref === '/employee/preferences' ? t('personalSettings') : t('settings');
  const mobileCopy = useTranslations('OwnerMobile');
  const current = useLocale();
  const [failed, setFailed] = useState<'signOutFailed' | 'switchFailed' | null>(null);

  async function switchTo(businessId: string) {
    setFailed(null);
    if (!(await switchWorkplace(businessId))) setFailed('switchFailed');
  }

  async function leave() {
    setFailed(null);
    if (!(await signOut())) setFailed('signOutFailed');
  }

  return (
    <div className="relative flex items-center gap-2">
      {failed && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{t(failed)}</p>}
      {workplaces.length > 0 && <Menu
        label={`${mobileCopy('workspace')}: ${workplaces.find(workplace => workplace.current)?.name ?? mobileCopy('workspace')}`}
        trigger={<><Buildings size={18} {...icon} /><span className="max-w-20 truncate sm:max-w-36">{workplaces.find(workplace => workplace.current)?.name ?? mobileCopy('workspace')}</span><CaretDown size={14} {...icon} /></>}
        triggerClassName="inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center gap-1 rounded-md px-1 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        items={[
          ...workplaces.map(workplace => ({ label: workplace.name, current: workplace.current, onSelect: workplace.current ? undefined : () => switchTo(workplace.businessId) })),
          ...(scheduleHref ? [{ label: view('managerView'), href: scheduleHref, groupStart: true }] : []),
          ...(employeeHref ? [{ label: view('employeeView'), href: employeeHref, groupStart: !scheduleHref }] : []),
        ]}
      />}
      {mobile && <div className="sm:hidden">
        <MobileSheet title={t('account')} trigger={<span className="flex size-8 items-center justify-center rounded-full bg-accent/10"><UserCircle size={22} {...icon} /></span>} triggerClassName="inline-flex size-11 items-center justify-center rounded-full text-accent focus-visible:outline-2 focus-visible:outline-accent">
          {() => <>
            <div className="mb-5 text-center">
              <span className="mx-auto mb-3 flex size-16 items-center justify-center rounded-full bg-accent/10 text-accent"><UserCircle size={36} {...icon} /></span>
              {email && <p className="break-all text-base font-medium">{email}</p>}
            </div>
            <label className={mobileRowClass}>
              <span className={mobileTileClass}><Globe size={22} {...icon} /></span><span className="flex-1">{names('label')}</span>
              <select aria-label={names('label')} value={current} className="min-h-11 max-w-[50%] bg-transparent text-right" onChange={event => { const form = new FormData(); form.set('locale', event.target.value); void setLocale(form); }}>
                {locales.map(locale => <option key={locale} value={locale}>{names(locale)}</option>)}
              </select>
            </label>
            {!workplaces.length && scheduleHref && <Link href={scheduleHref} className={mobileRowClass}>{view('managerView')}</Link>}
            {!workplaces.length && employeeHref && <Link href={employeeHref} className={mobileRowClass}>{view('employeeView')}</Link>}
            {settingsHref && <Link href={settingsHref} className={mobileRowClass}>{settingsLabel}</Link>}
            <Link href="/account/sign-out" className={mobileRowClass}><span className={mobileTileClass}><SignOut size={22} {...icon} /></span>{t('signOutEverywhere')}</Link>
            <button type="button" className={mobileRowClass} onClick={() => void leave()}><span className={mobileTileClass}><SignOut size={22} {...icon} /></span>{t('signOut')}</button>
            {failed && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{t(failed)}</p>}
          </>}
        </MobileSheet>
      </div>}
      <div className={`flex items-center gap-2 ${mobile ? 'max-sm:hidden' : ''}`}>
      <Menu
        label={`${names('label')}: ${names(current === 'et' ? 'et' : 'en')}`}
        trigger={<><Image src={`/flags/${current === 'et' ? 'ee' : 'gb'}.svg`} width={24} height={18} alt="" unoptimized className="rounded-sm ring-1 ring-zinc-950/25 dark:ring-zinc-50/40" /><span className="hidden lg:inline">{names('label')}</span></>}
        triggerClassName="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-md text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        items={locales.map((locale) => ({
          label: names(locale),
          current: locale === current,
          onSelect: () => {
            const form = new FormData();
            form.set('locale', locale);
            return setLocale(form);
          },
        }))}
      />
      <Menu
        label={t('account')}
        heading={email}
        trigger={(
          <>
            <UserCircle size={24} {...icon} />
            <span className="hidden lg:inline">{t('account')}</span>
            <CaretDown size={14} {...icon} />
          </>
        )}
        triggerClassName="inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center gap-0.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        items={[
          ...(!workplaces.length && scheduleHref ? [{ label: view('managerView'), href: scheduleHref }] : []),
          ...(!workplaces.length && employeeHref ? [{ label: view('employeeView'), href: employeeHref }] : []),
          ...(settingsHref ? [{ label: settingsLabel, href: settingsHref }] : []),
          { label: t('signOutEverywhere'), href: '/account/sign-out' },
          { label: t('signOut'), onSelect: leave },
        ]}
      />
      </div>
    </div>
  );
}
