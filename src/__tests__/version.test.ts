import { describe, expect, it, vi } from 'vitest';
import { loadVersion } from '../lib/version';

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
});
