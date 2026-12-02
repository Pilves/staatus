import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AuthForm } from '@/components/auth/auth-form';
import { AuthShell } from '@/components/auth/auth-shell';
import { isGoogleSignInConfigured } from '@/lib/auth/google';
import { getRequestTenantContext, getTenantBusiness } from '@/lib/tenant/context';

// `?kind=employee` on the link an employee invitation mails; anything else is
// the owner invitation this page was built for. The token stays in the
// fragment, so the query string carries nothing secret.
type Search = { searchParams: Promise<{ kind?: string; error?: string | string[] }> };
const invitationKind = (kind?: string) => (kind === 'employee' ? 'employee' as const : 'owner' as const);

// The Google callback sends people back here with the one thing that went
// wrong (ADR 0063); anything else in the query is ignored.
const GOOGLE_ERRORS = {
  mismatch: 'invitationGoogleMismatch',
  unverified_email: 'googleUnverifiedEmail',
  failed: 'invitationGoogleFailed',
  invalid_invitation: 'expiredToken',
} as const;
const googleError = (error?: string | string[]) =>
  typeof error === 'string' && Object.hasOwn(GOOGLE_ERRORS, error) ? GOOGLE_ERRORS[error as keyof typeof GOOGLE_ERRORS] : undefined;

// The token that identifies the actual invitation stays client-side (never
// touches the server at page-render time), so the inviting business's name
// comes from the tenant already resolved from the host subdomain. `none` is
// the `*Description` messages' ICU `select` case for "name unavailable".
async function invitingBusinessName(context: Awaited<ReturnType<typeof getRequestTenantContext>>) {
  if (context.kind !== 'tenant') return 'none';
  const tenant = await getTenantBusiness(context.businessId);
  return tenant?.name ?? 'none';
}

export async function generateMetadata({ searchParams }: Search): Promise<Metadata> {
  const t = await getTranslations('Auth');
  const prefix = invitationKind((await searchParams).kind) === 'employee' ? 'employeeInvitation' : 'invitation';
  const business = await invitingBusinessName(await getRequestTenantContext());
  return {
    title: t(`${prefix}Title`),
    description: t(`${prefix}Description`, { business }),
    robots: { index: false, follow: false },
  };
}

export default async function AcceptInvitationPage({ searchParams }: Search) {
  const context = await getRequestTenantContext();
  if (context.kind !== 'tenant') notFound();
  const t = await getTranslations('Auth');
  const search = await searchParams;
  const kind = invitationKind(search.kind);
  const prefix = kind === 'employee' ? 'employeeInvitation' : 'invitation';
  const business = await invitingBusinessName(context);
  return (
    <AuthShell>
      <AuthForm
        mode="invite" invitationKind={kind} heading={{ title: t(`${prefix}Title`), description: t(`${prefix}Description`, { business }) }}
        google={isGoogleSignInConfigured() ? { error: googleError(search.error) } : undefined}
      />
    </AuthShell>
  );
}
