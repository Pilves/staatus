import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Exercise the real local UI using only the dedicated local fixture credentials.
const port = Number(process.env.STAATUS_WEB_PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid STAATUS_WEB_PORT');
const password = (await readFile('.local/workspace-owner', 'utf8')).trim();
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
  args: ['--host-resolver-rules=MAP *.localhost 127.0.0.1'],
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(45_000);
  const landing = await page.goto(`http://localhost:${port}/en/register`);
  assert.equal(landing?.status(), 200);
  await page.locator('main form input[type="email"]').waitFor();
  for (const [host, expectedStatus] of [['team', 200], ['admin', 401]]) {
    await page.goto(`http://${host}.localhost:${port}/login`);
    await page.locator('input[name="email"]').fill('owner@example.invalid');
    await page.locator('input[name="password"]').fill(password);
    const login = page.locator('form').filter({ has: page.locator('input[name="password"]') });
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST'),
      login.locator('button[type="submit"]').click(),
    ]);
    assert.equal(response.status(), expectedStatus);
    if (host === 'team') await page.waitForURL(url => url.pathname.startsWith('/owner'));
  }
  console.log('Registration form, workspace owner sign-in and platform-admin restriction passed.');
} finally { await browser.close(); }
