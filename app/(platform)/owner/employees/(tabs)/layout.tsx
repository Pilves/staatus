import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { PeopleTabs } from '@/components/people/people-tabs';
import motion from '@/components/people/people-motion.module.css';
import { requirePageAccess } from '@/lib/auth/page-access';

const tabs = [
  { href: '/owner/employees', key: 'tabPeople', ownerOnly: false },
  { href: '/owner/employees/table', key: 'tabTable', ownerOnly: false },
  { href: '/owner/employees/roles', key: 'tabRoles', ownerOnly: true },
  { href: '/owner/employees/data-requests', key: 'tabDataRequests', ownerOnly: false },
] as const;

/**
 * The heading and tabs every People tab shares. A layout keeps them mounted
 * while the tab below changes, so a click swaps only the content. A location
 * manager manages the people at their locations, edits them as a
 * table without pay and handles their data requests;
 * roles stay the owner's, and that page checks it itself.
 */
export default async function PeopleLayout({ children }: { children: ReactNode }) {
  const page = await requirePageAccess(['owner', 'location_manager']);
  if (!page) return <AccessDenied />;
  const t = await getTranslations('OwnerEmployees');
  return (
    // Relative: a tab's own actions (Everyone's) join the title line from 1024px.
    <main data-people className={`${motion.surface} relative`}>
      <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
      <PeopleTabs label={t('tabsLabel')} items={tabs.filter((tab) => page.role === 'owner' || !tab.ownerOnly).map((tab) => ({ href: tab.href, label: t(tab.key) }))} />
      {children}
    </main>
  );
}
