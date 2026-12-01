import { describe, expect, it, vi } from 'vitest';
import { loadVersion, versionLabel } from '../lib/version';

const reply = (body: unknown, ok = true) =>
  vi.fn().mockResolvedValue({ ok, json: async () => body }) as unknown as typeof fetch;

describe('loadVersion', () => {
  it('reads the sha from version.json and shortens it to 7 characters', async () => {
    const v = await loadVersion(reply({ sha: '0123456789abcdef0123456789abcdef01234567' }));
    expect(v).toEqual({ sha: '0123456789abcdef0123456789abcdef01234567', short: '0123456' });
  });

  it('resolves version.json relative to the page, so sub-paths work', async () => {
    const f = reply({ sha: 'abcdef1234' });
    await loadVersion(f);
    expect(f).toHaveBeenCalledWith('./version.json', expect.anything());
  });

  it('returns null when the file is missing, unreadable or has no sha', async () => {
    expect(await loadVersion(reply({}, false))).toBeNull();
    expect(await loadVersion(reply({ nope: 1 }))).toBeNull();
    expect(await loadVersion(vi.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch)).toBeNull();
  });
});

describe('versionLabel', () => {
  it('shows the short sha, and nothing when unknown', () => {
    expect(versionLabel({ sha: 'abcdef1234', short: 'abcdef1' })).toBe('Build abcdef1');
    expect(versionLabel(null)).toBe('');
  });
});
