'use client';

import { useState, type ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Buildings, CaretRight, Globe, SignOut, UserCircle } from '@phosphor-icons/react';
import { icon } from '@/components/icon';
import { Menu } from '@/components/kit/menu';
import { signOut, switchWorkplace } from '@/components/shell/account-actions';
import type { WorkplaceItem } from '@/components/shell/account-menu';

const locales = ['et', 'en'] as const;

const rowClass = 'flex min-h-14 w-full touch-manipulation items-center gap-3 px-1 text-left text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
const valueClass = 'ml-auto flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400';

export function RowIcon({ children }: { children: ReactNode }) {
  return <span aria-hidden className="inline-flex size-9 shrink-0 items-center justify-center rounded-md bg-accent/10 text-accent">{children}</span>;
}

/**
 * The account rows of the employee Me page: the workplace, with the
 * switcher when the person belongs to more than one, the language and Sign
 * out. The section rows above them are plain links from the server page.
 */
export function MeAccountRows({ workplace, workplaces, setLocale, profile }: {
  /** The current business name. */
  workplace: string;
  /** The Manage profile row, for a person with an employee record here. */
  profile?: { href: string; label: string };
  /** Every workplace, only when there are two or more. */
  workplaces: WorkplaceItem[];
  setLocale: (form: FormData) => Promise<void>;
}) {
  const t = useTranslations('EmployeePreferences');
  const shell = useTranslations('Shell');
  const names = useTranslations('LocaleSwitcher');
  const current = useLocale();
  const [failed, setFailed] = useState<'signOutFailed' | 'switchFailed' | null>(null);
  const chevron = <CaretRight size={16} {...icon} />;

  return (
    <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
      {profile && <li>
        <Link href={profile.href} className={rowClass}><RowIcon><UserCircle size={20} {...icon} /></RowIcon>{profile.label}<span className={valueClass}>{chevron}</span></Link>
      </li>}
      <li>
        {workplaces.length > 1
          ? <Menu label={t('workspace')} triggerClassName={rowClass}
              trigger={<><RowIcon><Buildings size={20} {...icon} /></RowIcon>{t('workspace')}<span className={valueClass}>{workplace}{chevron}</span></>}
              items={workplaces.map((item) => ({
                label: item.name,
                current: item.current,
                onSelect: item.current ? undefined : async () => { setFailed(null); if (!(await switchWorkplace(item.businessId))) setFailed('switchFailed'); },
              }))} />
          : <div className={rowClass}><RowIcon><Buildings size={20} {...icon} /></RowIcon>{t('workspace')}<span className={valueClass}>{workplace}</span></div>}
      </li>
      <li>
        <Menu label={t('language')} triggerClassName={rowClass}
          trigger={<><RowIcon><Globe size={20} {...icon} /></RowIcon>{t('language')}<span className={valueClass}>{names(current === 'et' ? 'et' : 'en')}<Image src={`/flags/${current === 'et' ? 'ee' : 'gb'}.svg`} width={20} height={15} alt="" unoptimized className="rounded-sm ring-1 ring-zinc-950/25 dark:ring-zinc-50/40" />{chevron}</span></>}
          items={locales.map((locale) => ({
            label: names(locale),
            current: locale === current,
            onSelect: () => { const form = new FormData(); form.set('locale', locale); return setLocale(form); },
          }))} />
      </li>
      <li>
        <button type="button" className={rowClass} onClick={async () => { setFailed(null); if (!(await signOut())) setFailed('signOutFailed'); }}>
          <RowIcon><SignOut size={20} {...icon} /></RowIcon>{shell('signOut')}
        </button>
        {failed && <p role="alert" className="pb-3 text-sm text-red-700 dark:text-red-300">{shell(failed)}</p>}
      </li>
    </ul>
  );
}
