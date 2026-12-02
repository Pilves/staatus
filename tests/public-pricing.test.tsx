import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import en from '@/messages/en.json';
import et from '@/messages/et.json';
const state = vi.hoisted(() => ({ locale: 'en' }));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: keyof typeof en.Billing) => (state.locale === 'et' ? et : en).Billing[key],
}));
import { Pricing } from '@/components/landing/pricing';

describe('public free access', () => {
  it.each(['en','et'])('lists publicly available modules without paid offers in %s', async locale => {
    state.locale = locale;
    const copy = locale === 'et' ? et : en;
    const html = renderToStaticMarkup(await Pricing({ muted: '' }));
    expect(html).toContain(copy.Billing.schedulingDescription);
    expect(html).toContain(copy.Billing.attendanceDescription);
    expect(html).not.toContain(copy.Billing.tasksDescription);
    expect(html).not.toMatch(/stripe|checkout|€|price_/i);
  });
});
