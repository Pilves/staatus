import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { BusinessDirectory } from '@/components/admin/business-directory';
import { BusinessForm } from '@/components/admin/business-form';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { AuthShell } from '@/components/auth/auth-shell';
import { setLocale } from '@/components/locale-switcher';
import { AccountMenu } from '@/components/shell/account-menu';
import { AccountRequestActions } from '@/components/admin/account-request-actions';
import { listAccountRequests, REQUEST_STATUSES, type AccountRequestItem, type RequestStatus } from '@/lib/admin/account-requests';
import { listBusinessesWithStatus, type BusinessListItem } from '@/lib/admin/businesses';
import { requirePageAccess } from '@/lib/auth/page-access';
import { formatMoment } from '@/lib/i18n/dates';
import { logAdminFailure } from '@/lib/logging';

export async function generateMetadata() {
  const t = await getTranslations('AdminBusinesses');
  return { title: t('pageTitle') };
}

const link = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

export default async function AdminPage({ searchParams }: { searchParams?: Promise<{ requests?: string }> } = {}) {
  const access = await requirePageAccess(['admin']);
  if (!access) return <AccessDenied />;
  const filter = (await searchParams)?.requests;
  // New first by default; `all` lifts the filter.
  const status: RequestStatus | null = filter === 'all' ? null
    : REQUEST_STATUSES.find((value) => value === filter) ?? 'new';
  const t = await getTranslations('AdminBusinesses');
  let businesses: BusinessListItem[] | null;
  try {
    businesses = await listBusinessesWithStatus(await pageRequest());
  } catch {
    logAdminFailure('businessList');
    return <AuthShell title={t('title')} description={t('loadError')}>
      <a href="/admin" className="inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">{t('reload')}</a>
    </AuthShell>;
  }
  if (!businesses) return <AccessDenied />;
  const home = await getTranslations('HomePage');
  let requests: AccountRequestItem[] | null;
  try {
    requests = await listAccountRequests(await pageRequest(), status);
  } catch {
    logAdminFailure('accountRequestRead');
    requests = null;
  }

  return (
    <main className="mx-auto min-h-dvh max-w-4xl px-[max(1.5rem,env(safe-area-inset-left),env(safe-area-inset-right))] pt-[max(2rem,env(safe-area-inset-top))] pb-[max(3rem,env(safe-area-inset-bottom))] sm:px-8">
      <header className="mb-10 flex items-center justify-between gap-4">
        <Link href="/" className="inline-flex min-h-11 touch-manipulation items-center rounded-sm text-lg font-semibold outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">{home('title')}</Link>
        <AccountMenu setLocale={setLocale} email={access.user.email} />
      </header>
      <h1 className="text-3xl font-medium text-balance">{t('title')}</h1>
      <AccountRequests requests={requests} status={status} />
      <section aria-labelledby="business-list" className="mt-10">
        <h2 id="business-list" className="text-lg font-medium">{t('listTitle')}</h2>
        {businesses.length === 0 ? <p className="mt-4 text-base leading-7 text-zinc-600 dark:text-zinc-400">{t('empty')}</p> : <BusinessDirectory businesses={businesses} />}
      </section>

      <BusinessForm initiallyOpen={businesses.length === 0} />
    </main>
  );
}

async function AccountRequests({ requests, status }: { requests: AccountRequestItem[] | null; status: RequestStatus | null }) {
  const t = await getTranslations('AdminAccountRequests');
  const register = await getTranslations('Register');
  const locale = await getLocale();
  // A request has no tenant yet, so show its timestamps in UTC.
  const date = (at: Date) => formatMoment(locale, at, 'UTC');
  const rootDomain = process.env.APP_ROOT_DOMAIN || 'olek.app';
  const muted = 'text-zinc-600 dark:text-zinc-400';
  return (
    <section aria-labelledby="account-requests" className="mt-8">
      <h2 id="account-requests" className="text-lg font-medium">{t('title')}</h2>
      <nav aria-label={t('filterLabel')} className="mt-2 flex flex-wrap gap-x-5">
        {([...REQUEST_STATUSES, 'all'] as const).map((value) => (
          <Link key={value} href={`/admin?requests=${value}`} aria-current={(status ?? 'all') === value ? 'page' : undefined}
            className={`${link} aria-[current=page]:font-medium aria-[current=page]:no-underline`}>{t(`filter_${value}`)}</Link>
        ))}
      </nav>
      {requests === null ? <p className={`mt-4 text-base leading-7 ${muted}`}>{t('loadError')}</p>
        : requests.length === 0 ? <p className={`mt-4 text-base leading-7 ${muted}`}>{t(status ? `empty_${status}` : 'empty_all')}</p>
        : (
          <ul className="mt-4 divide-y divide-zinc-300 border-y border-zinc-300 dark:divide-zinc-700 dark:border-zinc-700">
            {requests.map((request) => (
              <li key={request.id}>
                <details open={requests.length === 1} className="py-3">
                  <summary className="min-h-11 cursor-pointer rounded-sm py-2 outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent">
                    <span className="font-medium [overflow-wrap:anywhere]">{request.businessName}</span>
                    <span className={`ml-3 text-sm ${muted}`}>{t(`status_${request.status}`)} · {date(request.createdAt)}</span>
                  </summary>
                  <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm leading-6 sm:grid-cols-[10rem_1fr]">
                    {([
                      ['contact', request.contactName], ['email', request.email], ['phone', request.phone],
                      ['address', request.desiredSubdomain && `${request.desiredSubdomain}.${rootDomain}`],
                      ['size', register(`size_${request.rosterSize}`)], ['message', request.message],
                      ['handled', request.handledAt && date(request.handledAt)],
                    ] as const).filter(([, value]) => value).map(([field, value]) => (
                      <div key={field} className="contents">
                        <dt className={muted}>{t(`field_${field}`)}</dt>
                        <dd className="[overflow-wrap:anywhere] whitespace-pre-line">{value}</dd>
                      </div>
                    ))}
                  </dl>
                  {request.businessId && <Link href={`/admin/businesses/${request.businessId}`} className={`${link} mt-2`}>{t('openBusiness')}</Link>}
                  {request.status === 'new' && (
                    <AccountRequestActions requestId={request.id} initialName={request.businessName}
                      initialSubdomain={request.desiredSubdomain ?? ''} rootDomain={rootDomain} />
                  )}
                </details>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
