import { expect, test } from '@playwright/test';
import { watchCsp } from './csp-watch';

// The CSP in index.html must be active (it blocks injected inline script) and must not break the app:
// a full flow produces no CSP violation. (The on-device flow with the real model is in real-csp.spec.ts.)

test('the CSP is active: injected inline script and remote script are blocked', async ({ page }) => {
  const csp = await watchCsp(page);
  await page.goto('/');
  await page.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__pwned = 1';
    document.body.append(s);
    const r = document.createElement('script');
    r.src = 'https://evil.example/x.js';
    document.body.append(r);
  });
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  const seen = (await csp.all()).join('\n');
  expect(seen).toContain('script-src');
});

test('the app works end to end under the CSP: no violations', async ({ page }) => {
  const csp = await watchCsp(page);
  await page.route('https://api.openai.com/**', async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    await route.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify({ segments: [{ start: 0, end: 1, text: 'Hello under CSP.' }] }),
    });
  });
  await page.goto('/');
  await page.getByLabel(/Use OpenAI instead/).check();
  await page.getByLabel('Your OpenAI API key').fill('sk-test-fake-0000');
  await page
    .getByTestId('file-input')
    .setInputFiles({ name: 'a.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(100) });
  await page.getByRole('button', { name: 'Transcribe' }).click();
  await expect(page.getByText('Hello under CSP.')).toBeVisible();
  expect(await csp.all()).toEqual([]);
});
