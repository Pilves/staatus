import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { requirePageAccess, type PageRole } from '@/lib/auth/page-access';
import { AuthShell } from './auth-shell';

const linkClassName = 'inline-flex min-h-11 items-center rounded-md text-sm text-zinc-700 underline decoration-accent underline-offset-4 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent dark:text-zinc-300';

export async function AccessDenied({ ownerOnly = false }: { ownerOnly?: boolean } = {}) {
  const t = await getTranslations('WorkspaceEntry');
  if (ownerOnly && await requirePageAccess(['location_manager'])) {
    return <AuthShell title={t('ownerOnlyTitle')} description={t('ownerOnlyDescription')}>
      <Link href="/owner/periods" className={linkClassName}>{(await getTranslations('OwnerNav'))('schedule')}</Link>
    </AuthShell>;
  }
  return (
    <AuthShell title={t('deniedTitle')} description={t('deniedDescription')}>
      <Link href="/login" className={linkClassName}>{t('signIn')}</Link>
    </AuthShell>
  );
}

/**
 * A signed-in owner or manager of this business with no employee record of
 * their own (an owner following a Me or calendar link). "Sign in with another
 * account" is the wrong answer for them: the fix is a People record.
 */
export async function NotAnEmployee({ role }: { role: 'owner' | 'location_manager' }) {
  const t = await getTranslations('WorkspaceEntry');
  return (
    <AuthShell title={t('notEmployeeTitle')} description={t(role === 'owner' ? 'notEmployeeOwner' : 'notEmployeeManager')}>
      {role === 'owner' && <Link href="/owner/employees" className={linkClassName}>{t('openPeople')}</Link>}
    </AuthShell>
  );
}

/**
 * Metadata for a layout that answers a refused visitor with `AccessDenied`:
 * the denial titles itself instead of the page that was asked for. A template
 * with no `%s` replaces whatever title the page below resolves. This asks
 * `requirePageAccess` itself, like every other consumer of it.
 */
export async function accessDeniedMetadata(roles: readonly PageRole[]): Promise<Metadata> {
  if (await requirePageAccess(roles)) return {};
  const ownerOnly = roles.length === 1 && roles[0] === 'owner' && await requirePageAccess(['location_manager']);
  const title = `${(await getTranslations('WorkspaceEntry'))(ownerOnly ? 'ownerOnlyTitle' : 'deniedTitle')} | Staatus`;
  return { title: { default: title, template: title } };
}

export async function WorkspaceEntry({ role, children }: { role: PageRole; children?: ReactNode }) {
  const identity = await requirePageAccess([role]);
  if (!identity) return <AccessDenied />;
  const t = await getTranslations('WorkspaceEntry');

  return (
    <AuthShell title={t(`${role}.title`)} description={t(`${role}.description`)}>
      <p className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t(`${role}.unavailable`)}</p>
      {children}
      <Link href="/login" className={`${linkClassName} mt-6`}>{t('signIn')}</Link>
    </AuthShell>
  );
}
