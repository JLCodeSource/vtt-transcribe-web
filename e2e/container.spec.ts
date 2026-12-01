import { expect, test } from '@playwright/test';

// Smoke test of the edge container (nginx serving the production build). Run by scripts/container-smoke.sh, which
// sets EDGE_URL. EXPECT_SHA, when set, is the git SHA the image was built from.

test('serves the app with no failed requests and shows the build sha in the footer', async ({ page, request }) => {
  const bad: string[] = [];
  page.on('response', (r) => {
    if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`);
  });
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  const res = await request.get('./version.json');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/json');
  const { sha } = (await res.json()) as { sha: string };
  expect(sha).toMatch(/^[0-9a-f]{7,40}$/);
  if (process.env.EXPECT_SHA) expect(sha).toBe(process.env.EXPECT_SHA);

  await expect(page.locator('footer')).toContainText(`Build ${sha.slice(0, 7)}`);
  expect(bad).toEqual([]);
});

test('serves the self-hosted ONNX Runtime with the right MIME types', async ({ request }) => {
  const wasm = await request.get('./ort/ort-wasm-simd-threaded.wasm');
  expect(wasm.status()).toBe(200);
  expect(wasm.headers()['content-type']).toContain('application/wasm');
  const mjs = await request.get('./ort/ort-wasm-simd-threaded.mjs');
  expect(mjs.status()).toBe(200);
  expect(mjs.headers()['content-type']).toMatch(/javascript/);
});

test('an unknown path is a 404, not the app shell', async ({ request }) => {
  expect((await request.get('./no-such-file.js')).status()).toBe(404);
});

test('sends the Content-Security-Policy header, and the page loads with no CSP violation', async ({
  page,
  request,
}) => {
  const seen: string[] = [];
  page.on('console', (m) => /content security policy/i.test(m.text()) && seen.push(m.text()));
  for (const path of ['./', './index.html', './version.json', './ort/ort-wasm-simd-threaded.mjs', './nope']) {
    const csp = (await request.get(path)).headers()['content-security-policy'];
    expect(csp, path).toContain("default-src 'self'");
    expect(csp, path).toContain("frame-ancestors 'none'");
    expect(csp, path).toContain("object-src 'none'");
  }
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(seen).toEqual([]);
});
