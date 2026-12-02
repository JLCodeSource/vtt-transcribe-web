import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Every Playwright container image must match the @playwright/test version in package.json, or the browsers it ships
// are not the ones the test runner looks for ("Executable doesn't exist").
const read = (path: string) => readFileSync(path, 'utf8');
const wanted = JSON.parse(read('package.json')).devDependencies['@playwright/test'] as string;
// Container images (mcr.microsoft.com/playwright:vX) and global CLI installs (playwright@X)
const pinnedVersions = (text: string) =>
  [...text.matchAll(/(?:mcr\.microsoft\.com\/playwright:v|playwright@)([0-9]+\.[0-9]+\.[0-9]+)/g)].map((m) => m[1]);

describe('Playwright images', () => {
  it.each(['Dockerfile.e2e', 'scripts/container-smoke.sh'])('%s uses the package.json version', (file) => {
    const found = pinnedVersions(read(file));
    expect(found.length).toBeGreaterThan(0);
    expect(found).toEqual(found.map(() => wanted));
  });
});
