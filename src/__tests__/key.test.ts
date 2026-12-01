// Characterisation: where the bring-your-own OpenAI key lives and where it goes. Passes on arrival.
import { readdirSync, readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLocalSettings, forgetKey, loadSavedKey, saveKey } from '../lib/settings';
import { OpenAIEngine } from '../lib/openai';
import { OpenAITranslator } from '../lib/translate';

const KEY = 'sk-test-secret-123';

beforeEach(() => localStorage.clear());

describe('stored key', () => {
  it('is never written unless saveKey is called (memory only by default)', () => {
    expect(loadSavedKey()).toBe('');
    expect(JSON.stringify({ ...localStorage })).not.toContain(KEY);
  });
  it('is persisted by saveKey and removed by forgetKey ("remember" turned off)', () => {
    saveKey(KEY);
    expect(loadSavedKey()).toBe(KEY);
    forgetKey();
    expect(loadSavedKey()).toBe('');
    expect(JSON.stringify({ ...localStorage })).not.toContain(KEY);
  });
  it('is removed by "Delete all my data" along with the other preferences', () => {
    saveKey(KEY);
    localStorage.setItem('vtt.theme', 'dark');
    clearLocalSettings();
    expect(localStorage.length).toBe(0);
  });
});

describe('where the key is sent', () => {
  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => '' });

  it('transcription: only an Authorization header, only to api.openai.com, never in the URL or body', async () => {
    const f = vi.fn().mockResolvedValue(ok({ segments: [] }));
    await new OpenAIEngine({ apiKey: ` ${KEY} `, fetchImpl: f }).transcribe(new Blob(['x']));
    const [url, init] = f.mock.calls[0];
    expect(new URL(url).origin).toBe('https://api.openai.com');
    expect(url).not.toContain(KEY);
    expect(init.headers).toEqual({ Authorization: `Bearer ${KEY}` });
    expect([...(init.body as FormData).values()].join()).not.toContain(KEY);
  });

  it('translation: only an Authorization header, only to api.openai.com, never in the body', async () => {
    const f = vi.fn().mockResolvedValue(ok({ choices: [{ message: { content: '{"translations":["hola"]}' } }] }));
    await new OpenAITranslator({ apiKey: KEY, fetchImpl: f })
      .translate([{ start: 0, end: 1, text: 'hi' }], { to: 'es' })
      .catch(() => {});
    expect(f).toHaveBeenCalled();
    const [url, init] = f.mock.calls[0];
    expect(new URL(url).origin).toBe('https://api.openai.com');
    expect(init.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(String(init.body)).not.toContain(KEY);
  });

  it('is never logged: no console call in the app sources', () => {
    const files = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? (e.name === '__tests__' ? [] : files(`${d}/${e.name}`)) : [`${d}/${e.name}`],
      );
    for (const f of files('src').filter((f) => /\.(svelte|ts)$/.test(f)))
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/console\.(log|debug|info|warn|error|trace)/);
  });
});
