import type { Page } from '@playwright/test';

/** Records every CSP violation the page reports. */
export async function watchCsp(page: Page) {
  const violations: string[] = [];
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
  page.on('console', (m) => /content security policy/i.test(m.text()) && violations.push(m.text()));
  return {
    all: async () => [...violations, ...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp))],
  };
}
