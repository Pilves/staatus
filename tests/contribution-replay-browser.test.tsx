import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { beforeAll, describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import et from '@/messages/et.json';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = 'https://support.example.invalid/owner/billing';
const browserPath = process.env.CHROMIUM_PATH;
const available = existsSync(browserPath || chromium.executablePath()) || process.env.E2E_VERIFY === '1';

describe.skipIf(!available)('contribution Checkout replay in Chromium', () => {
  let script: string;
  beforeAll(async () => {
    const entry = `import { createRoot } from 'react-dom/client';
      import { NextIntlClientProvider } from 'next-intl';
      import { BillingAction } from '@/components/billing/billing-action';
      import en from '@/messages/en.json';
      import et from '@/messages/et.json';
      const locale = document.documentElement.lang;
      createRoot(document.querySelector('main')).render(<NextIntlClientProvider locale={locale} timeZone="UTC" messages={locale === 'en' ? en : et}><BillingAction allowMonthly /></NextIntlClientProvider>);`;
    const result = await build({ stdin: { contents: entry, resolveDir: root, loader: 'tsx' }, bundle: true, write: false,
      format: 'iife', jsx: 'automatic', alias: { '@': root }, define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' }, logLevel: 'error' });
    script = result.outputFiles[0].text;
  });

  for (const [locale, width] of [['en', 1280], ['et', 390]] as const) {
    it(`requires a new contribution after completion or browser back (${locale}, ${width}px)`, async () => {
      const t = (locale === 'en' ? en : et).Billing;
      const browser = await chromium.launch({ executablePath: browserPath || undefined });
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      page.setDefaultTimeout(5_000);
      const browserErrors: string[] = [];
      page.on('pageerror', error => browserErrors.push(error.message));
      const attempts: string[] = [];
      const responses = ['billing_unavailable', 'checkout_completed', 'checkout_expired', 'success'];
      try {
        await page.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.pathname === '/api/owner/billing/checkout') {
            attempts.push(route.request().postDataJSON().requestId);
            const outcome = responses.shift();
            return route.fulfill(outcome === 'success'
              ? { status: 200, json: { url: 'https://checkout.stripe.com/fixture' } }
              : { status: outcome === 'billing_unavailable' ? 503 : 409, json: { error: outcome } });
          }
          if (url.href === fixture) return route.fulfill({ contentType: 'text/html', body: `<html lang="${locale}"><main></main><script src="/fixture.js"></script></html>` });
          if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: script });
          if (url.href === 'https://checkout.stripe.com/fixture') return route.fulfill({ contentType: 'text/html', body: '<p>Local hosted-checkout fixture</p>' });
          return route.abort();
        });
        await page.goto(fixture);
        const pay = page.getByRole('button', { name: t.contribute.split('{amount}')[0], exact: false });
        const newContribution = page.getByRole('button', { name: t.newContribution, exact: true });
        await pay.click();
        await page.getByRole('alert').waitFor();
        await pay.click();
        await page.getByText(t.completed, { exact: true }).waitFor();
        expect(attempts[0]).toBe(attempts[1]);
        expect(await page.getByRole('radio').count()).toBe(0);
        await page.reload();
        await page.getByText(t.completed, { exact: true }).waitFor();
        await newContribution.click();
        expect(attempts).toHaveLength(2);
        await pay.click();
        await page.getByRole('alert').waitFor();
        expect(attempts[2]).not.toBe(attempts[1]);
        await pay.click();
        await page.waitForURL('https://checkout.stripe.com/fixture');
        expect(attempts[3]).not.toBe(attempts[2]);
        await page.goBack();
        await page.getByText(t.returned, { exact: true }).waitFor();
        expect(await page.getByRole('radio').count()).toBe(0);
        expect(await newContribution.isVisible()).toBe(true);
        expect(attempts).toHaveLength(4);
      } catch (error) {
        if (browserErrors.length) throw new Error(browserErrors.join(' / '), { cause: error });
        throw error;
      } finally { await browser.close(); }
    });
  }

  it('sends an entered whole-euro amount and refuses one outside the range (en, 1280px)', async () => {
    const t = en.Billing;
    const browser = await chromium.launch({ executablePath: browserPath || undefined });
    const page = await browser.newPage({ viewport: { width: 1280, height: 844 } });
    page.setDefaultTimeout(5_000);
    const sent: unknown[] = [];
    try {
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.pathname === '/api/owner/billing/checkout') {
          sent.push(route.request().postDataJSON().euros);
          return route.fulfill({ status: 200, json: { url: 'https://checkout.stripe.com/fixture' } });
        }
        if (url.href === fixture) return route.fulfill({ contentType: 'text/html', body: '<html lang="en"><main></main><script src="/fixture.js"></script></html>' });
        if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: script });
        if (url.href === 'https://checkout.stripe.com/fixture') return route.fulfill({ contentType: 'text/html', body: '<p>Local hosted-checkout fixture</p>' });
        return route.abort();
      });
      await page.goto(fixture);
      await page.getByRole('radio', { name: t.otherAmount }).check();
      const field = page.getByLabel(t.otherAmountLabel);
      await field.fill('3');
      await field.press('Enter');
      await page.getByRole('alert').getByText(t.otherAmountInvalid.replace('{min}', '€5').replace('{max}', '€1,000')).waitFor();
      expect(sent).toEqual([]);
      await field.fill('40');
      await page.getByRole('button', { name: t.contribute.replace('{amount}', '€40'), exact: true }).click();
      await page.waitForURL('https://checkout.stripe.com/fixture');
      expect(sent).toEqual([40]);
    } finally { await browser.close(); }
  });
});
