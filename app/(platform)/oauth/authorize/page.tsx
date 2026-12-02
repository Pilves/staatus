import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AuthShell } from '@/components/auth/auth-shell';
import { employeeAccess, hostBusinessId } from '@/lib/auth/employee-access';
import { checkAuthorizeRequest, redirectWith } from '@/lib/auth/oauth';
import { pageRequest } from '@/lib/auth/page-request';
import { getTenantBusiness } from '@/lib/tenant/context';
import motion from '@/components/auth/auth-motion.module.css';

/**
 * The consent screen of the employee OAuth flow (ADR 0069): an AI
 * app asks to act as the signed-in employee. Only a request whose client and
 * redirect URI are registered is ever sent back; anything else is explained
 * here. The decision is a plain form post to `/api/oauth/authorize`, which
 * checks the request and the person again.
 */

const primaryClass = `inline-flex min-h-12 w-full touch-manipulation select-none items-center justify-center rounded-[6px] bg-accent px-4 py-3 text-base font-medium text-[var(--on-accent)] hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent ${motion.press}`;
const secondaryClass = `inline-flex min-h-12 w-full touch-manipulation select-none items-center justify-center rounded-[6px] border border-zinc-500 px-4 py-3 text-base font-medium hover:outline hover:outline-1 hover:outline-offset-2 hover:outline-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent ${motion.press}`;

const PARAMS = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'] as const;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('AgentConsent');
  return { title: t('metaTitle') };
}

export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const t = await getTranslations('AgentConsent');
  const raw = await searchParams;
  const params = Object.fromEntries(PARAMS.map((key) => [key, typeof raw[key] === 'string' ? raw[key] : undefined]));
  const request = await pageRequest();
  const businessId = await hostBusinessId(request);
  const host = request.headers.get('host') ?? '';
  const checked = businessId ? await checkAuthorizeRequest(businessId, host, params) : null;

  if (!businessId || !checked || ('refusal' in checked && checked.redirect === false)) {
    return <AuthShell title={t('invalidTitle')} description={t('invalid')}>{null}</AuthShell>;
  }
  if ('refusal' in checked) redirect(redirectWith(checked.redirect, { error: checked.refusal.error, state: checked.state }));

  const { request: authorize } = checked;
  const client = authorize.clientName;
  const person = await employeeAccess(request);
  if ('error' in person) {
    if (person.error !== 'unauthorized') return <AuthShell title={t('invalidTitle')} description={t('notEmployee')}>{null}</AuthShell>;
    const query = new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined));
    const next = `/oauth/authorize?${query}`;
    return (
      <AuthShell title={t('signInTitle')} description={t('signInLead', { client })}>
        <a href={`/login?next=${encodeURIComponent(next)}`} className={`mt-8 ${primaryClass}`}>{t('signIn')}</a>
      </AuthShell>
    );
  }

  const business = (await getTenantBusiness(businessId))?.name ?? '';
  // The phone app's own scheme has no host to name.
  const redirectHost = new URL(authorize.redirectUri).host;
  return (
    <AuthShell title={t('title', { client })} description={t('lead', { client, business })}>
      <ul className="mt-8 list-disc space-y-2 pl-5 text-base leading-7">
        {authorize.scopes.includes('employee:read') && <li>{t('canRead')}</li>}
        {authorize.scopes.includes('employee:write') && <li>{t('canWrite')}</li>}
      </ul>
      <p className="mt-6 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('manager')}</p>
      <p className="mt-2 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{redirectHost ? t('unverified', { host: redirectHost }) : t('unverifiedApp')}</p>
      <form method="post" action="/api/oauth/authorize" className="mt-8 grid gap-3">
        {Object.entries(params).map(([key, value]) => value !== undefined && <input key={key} type="hidden" name={key} value={value} />)}
        <button type="submit" name="decision" value="allow" className={primaryClass}>{t('allow')}</button>
        <button type="submit" name="decision" value="deny" className={secondaryClass}>{t('deny')}</button>
      </form>
    </AuthShell>
  );
}
