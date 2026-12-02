import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../messages/en.json';
import et from '../messages/et.json';

const mocks = vi.hoisted(() => ({ access: vi.fn(), summary: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/auth/page-access', () => ({ requirePageAccess: mocks.access }));
vi.mock('@/lib/billing/service', () => ({ getBillingSummary: mocks.summary }));
vi.mock('@/components/auth/workspace-entry', () => ({ AccessDenied: () => 'access-denied' }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/owner/billing', useSearchParams: () => new URLSearchParams() }));
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  // Billing renders in the Settings frame, so its nav reads Settings, Shell and ApiTokens messages too.
  getTranslations: async (namespace: keyof typeof en) => (key: string, values: Record<string, string> = {}) =>
    (key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], en[namespace]) as string)
      .replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? ''),
}));
vi.mock('next-intl', () => ({ useLocale: () => 'en', useTranslations: () => (key: keyof typeof en.Billing, values?: { amount: string }) => en.Billing[key].replace('{amount}', values?.amount ?? '') }));

const BillingPage = (await import('@/app/(platform)/owner/billing/page')).default;
const render = (checkout?: string) => BillingPage({ searchParams: Promise.resolve({ checkout }) }).then(renderToStaticMarkup);
describe('optional support in Settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.access.mockResolvedValue({ role: 'owner' });
    mocks.summary.mockResolvedValue({ enabled: true, monthly: [] });
  });

  it('shows free access, three optional one-time amounts and an other amount', async () => {
    const html = await render();
    expect(html).toContain(en.Billing.intro);
    expect(html).toContain('href="/owner/billing"');
    expect(html.match(/type="radio"/g)).toHaveLength(6);
    expect(html).toContain(en.Billing.otherAmount);
    expect(html).toContain('Donate €5 once');
    expect(html).not.toContain(en.Billing.yourSupport);
  });

  it('requires an explicit new contribution after returning from Stripe', async () => {
    const html = await render('returned');
    expect(html).toContain(en.Billing.returned);
    expect(html).toContain(en.Billing.newContribution);
    expect(html).not.toContain('type="radio"');
  });

  it('keeps cancellation available to a donor when new support is disabled', async () => {
    mocks.summary.mockResolvedValue({ enabled: false, monthly: [{ id: 'sub_fixture', ends: false, euros: 5 }] });
    const html = await render('returned');
    expect(html).toContain(en.Billing.returned);
    expect(html).toContain(en.Billing.notConfigured);
    expect(html).toContain(en.Billing.stop);
    expect(html).toContain(en.Billing.yourSupport);
    expect(html).not.toContain('type="radio"');
  });

  it('guards the page before reading financial state and handles unavailable data', async () => {
    mocks.access.mockResolvedValue(null);
    expect(await render()).toContain('access-denied');
    expect(mocks.summary).not.toHaveBeenCalled();
    mocks.access.mockResolvedValue({ role: 'owner' });
    mocks.summary.mockRejectedValue(new Error('unavailable'));
    expect(await render()).toContain(en.Billing.loadError);
  });

  it('has matching localized amounts, messages and placeholders', () => {
    expect(Object.keys(en.Billing).sort()).toEqual(Object.keys(et.Billing).sort());
    for (const key of Object.keys(en.Billing) as (keyof typeof en.Billing)[])
      expect(en.Billing[key].match(/\{\w+\}/g)).toEqual(et.Billing[key].match(/\{\w+\}/g));
  });
});
