import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { BillingAction, StopMonthly } from '@/components/billing/billing-action';
import { settingsNavGroups } from '@/components/settings/nav-groups';
import { Block, mutedClass } from '@/components/settings/section';
import { SettingsNav } from '@/components/settings/settings-nav';
import { requirePageAccess } from '@/lib/auth/page-access';
import { pageRequest } from '@/lib/auth/page-request';
import { supportEmail } from '@/lib/site';
import { getBillingSummary } from '@/lib/billing/service';

export async function generateMetadata() {
  const t = await getTranslations('Billing');
  return { title: t('pageTitle') };
}

export default async function BillingPage({ searchParams }: { searchParams: Promise<{ checkout?: string }> }) {
  if (!await requirePageAccess(['owner'])) return <AccessDenied ownerOnly />;
  const t = await getTranslations('Billing');
  const settings = await getTranslations('Settings');
  const shell = await getTranslations('Shell');
  const summary = await getBillingSummary(await pageRequest()).catch(() => null);
  if (summary && 'error' in summary) return <AccessDenied />;
  const money = new Intl.NumberFormat(await getLocale(), { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 });
  const returned = (await searchParams).checkout === 'returned';

  return <main>
    <header className="mb-8">
      <h1 className="text-3xl font-medium text-balance">{settings('title')}</h1>
      <p className={`mt-2 ${mutedClass}`}>{settings('description')}</p>
    </header>
    <div className="md:grid md:grid-cols-[11rem_minmax(0,1fr)] md:gap-10">
      <SettingsNav label={settings('sectionLabel')} loading={shell('loading')} current="billing" groups={await settingsNavGroups()} />
      <div className="min-w-0">
        <Block id="billing" title={t('title')} description={t('intro')}>
          {returned && !summary?.enabled && <p role="status" className="mb-6">{t('returned')}</p>}
          {!summary ? <p role="alert">{t('loadError')} <Link className="underline" href="/owner/billing">{t('refresh')}</Link></p> : <>
            {summary.enabled ? <BillingAction returned={returned} allowMonthly={summary.monthly?.length === 0} /> : <p className={mutedClass}>{t('notConfigured')}</p>}
            {summary.monthly === null && <p role="alert" className="mt-6">{t('statusUnknown')} <a className="underline" href={`mailto:${supportEmail()}`}>{t('contactSupport')}</a></p>}
            {summary.monthly && summary.monthly.length > 0 && <section className="mt-8 space-y-3 border-t border-zinc-300 pt-6 dark:border-zinc-700">
              <h3 className="text-lg font-medium">{t('yourSupport')}</h3>
              {summary.monthly.map(sub => <div key={sub.id} className="space-y-3">
                {sub.euros !== null && <p>{t('monthlyAmount', { amount: money.format(sub.euros) })}</p>}
                {sub.ends ? <p>{t('ending')}</p> : <StopMonthly subscriptionId={sub.id} />}
              </div>)}
            </section>}
          </>}
        </Block>
      </div>
    </div>
  </main>;
}
