import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalTranslator, OpenAITranslator, canTranslateLocally, localTargets, parseBatch } from '../lib/translate';
import { toSrt, toTxt, view } from '../lib/format';

const segs = [
  { start: 0, end: 1, text: 'Hello' },
  { start: 1, end: 2, text: 'Goodbye' },
];

describe('parseBatch', () => {
  it('parses numbered lines and wrapped text', () => {
    const m = parseBatch('LINE_0: Hola\nLINE_1: Adiós\nmuy pronto\n');
    expect(m.get(0)).toBe('Hola');
    expect(m.get(1)).toBe('Adiós muy pronto');
  });
});

describe('OpenAITranslator', () => {
  const reply = (content: string, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status }));
  it('translates and keeps order', async () => {
    const f = reply('LINE_0: Hola\nLINE_1: Adiós');
    const out = await new OpenAITranslator({ apiKey: 'k', fetchImpl: f }).translate(segs, { to: 'es' });
    expect(out).toEqual(['Hola', 'Adiós']);
    const body = JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.messages[0].content).toContain('Spanish');
  });
  it('falls back to the original line when the model drops one', async () => {
    const out = await new OpenAITranslator({ apiKey: 'k', fetchImpl: reply('LINE_0: Hola') }).translate(segs, {
      to: 'es',
    });
    expect(out).toEqual(['Hola', 'Goodbye']);
  });
  it('reports a bad key', async () => {
    await expect(
      new OpenAITranslator({ apiKey: 'k', fetchImpl: reply('', 401) }).translate(segs, { to: 'es' }),
    ).rejects.toMatchObject({ kind: 'auth' });
  });
});

describe('LocalTranslator', () => {
  it('uses one hop with English and two hops otherwise', async () => {
    const pairs: string[] = [];
    const t = new LocalTranslator(async ({ pair }) => {
      pairs.push(pair);
      return async (xs) => xs.map((x) => `${pair}:${x}`);
    });
    expect(await t.translate(segs, { from: 'en', to: 'fr' })).toEqual(['en-fr:Hello', 'en-fr:Goodbye']);
    expect(await t.translate([segs[0]], { from: 'de', to: 'fr' })).toEqual(['en-fr:de-en:Hello']);
    expect(pairs).toEqual(['en-fr', 'de-en']);
  });
  it('explains a missing pair', async () => {
    const t = new LocalTranslator(async () => {
      throw new Error('404');
    });
    await expect(t.translate(segs, { from: 'en', to: 'ja' })).rejects.toThrow(/OpenAI mode/);
  });
});

describe('exports with speakers and translation', () => {
  const s = [{ start: 0, end: 1, text: 'Hello', translation: 'Hola', speaker: 'Ada' }];
  it('prefixes the speaker and swaps in the translation', () => {
    expect(toTxt(view(s, true))).toBe('Ada: Hola\n');
    expect(toTxt(view(s, false))).toBe('Ada: Hello\n');
    expect(toSrt(view(s, true))).toContain('Ada: Hola');
  });
});

describe('parseBatch with malformed replies', () => {
  it('ignores text before the first LINE_ and blank lines, and accepts CRLF and leading spaces', () => {
    const m = parseBatch('Sure! Here you go:\r\n\r\n  LINE_0:  Hola  \r\nLINE_1:Adiós\r\n');
    expect([...m]).toEqual([
      [0, 'Hola'],
      [1, 'Adiós'],
    ]);
  });
  it('a repeated number keeps the last one; numbers are taken as written', () => {
    const m = parseBatch('LINE_0: a\nLINE_0: b\nLINE_07: c');
    expect(m.get(0)).toBe('b');
    expect(m.get(7)).toBe('c');
  });
  it('an empty line body continues with the wrapped text', () => {
    expect(parseBatch('LINE_2:\nwrapped').get(2)).toBe('wrapped');
  });
  it('lowercase or unprefixed lines are not recognised', () => {
    expect(parseBatch('line_0: x\n0: y').size).toBe(0);
  });
});

describe('OpenAITranslator characterisation', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ start: i, end: i + 1, text: `t${i}` }));
  /** Echoes each batch back as `LINE_k: T<text>`. */
  const echo = () =>
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { messages: Array<{ content: string }> };
      const content = body.messages[1].content.replace(/^LINE_(\d+): (.*)$/gm, 'LINE_$1: T$2');
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  const bodyOf = (f: ReturnType<typeof echo>, n = 0) => JSON.parse(f.mock.calls[n][1].body as string);

  it('sends batches of 40 numbered from 0 and maps them back in order, with progress per batch', async () => {
    const f = echo();
    const seen: Array<[number | null, string]> = [];
    const out = await new OpenAITranslator({ apiKey: 'k', fetchImpl: f as unknown as typeof fetch }).translate(
      many(85),
      { to: 'fr', onProgress: (p) => seen.push([p.fraction, p.message]) },
    );
    expect(f).toHaveBeenCalledTimes(3);
    expect(bodyOf(f, 1).messages[1].content.split('\n')[0]).toBe('LINE_0: t40');
    expect(out[0]).toBe('Tt0');
    expect(out[84]).toBe('Tt84');
    expect(seen).toEqual([
      [0, 'Translating to French… 0 of 85'],
      [40 / 85, 'Translating to French… 40 of 85'],
      [80 / 85, 'Translating to French… 80 of 85'],
      [1, 'Done'],
    ]);
  });

  it('posts to the default endpoint and model, or the configured ones, with a bearer key', async () => {
    const f = echo();
    await new OpenAITranslator({ apiKey: 'k1', fetchImpl: f as unknown as typeof fetch }).translate(segs, { to: 'de' });
    expect(f.mock.calls[0][0]).toBe('https://api.openai.com/v1/chat/completions');
    expect(bodyOf(f).model).toBe('gpt-4o-mini');
    expect((f.mock.calls[0][1].headers as Record<string, string>).Authorization).toBe('Bearer k1');
    const g = echo();
    await new OpenAITranslator({
      apiKey: 'k',
      baseUrl: 'http://proxy.test/v1',
      model: 'm',
      fetchImpl: g as unknown as typeof fetch,
    }).translate(segs, { to: 'de' });
    expect(g.mock.calls[0][0]).toBe('http://proxy.test/v1/chat/completions');
    expect(bodyOf(g).model).toBe('m');
  });

  it.each(['https://evil.example/v1', 'http://api.openai.com.evil.example/v1', 'not a url'])(
    'never sends the key to a non-local baseUrl override (%s)',
    async (baseUrl) => {
      const f = echo();
      await new OpenAITranslator({ apiKey: 'k', baseUrl, fetchImpl: f as unknown as typeof fetch }).translate(segs, {
        to: 'de',
      });
      expect(f.mock.calls[0][0]).toBe('https://api.openai.com/v1/chat/completions');
    },
  );

  it('flattens line breaks inside a segment so numbering stays one line per segment', async () => {
    const f = echo();
    await new OpenAITranslator({ apiKey: 'k', fetchImpl: f as unknown as typeof fetch }).translate(
      [{ start: 0, end: 1, text: 'two\n  lines' }],
      { to: 'es' },
    );
    expect(bodyOf(f).messages[1].content).toBe('LINE_0: two lines');
  });

  it('an empty translation, a missing choice or an empty reply falls back to the original text', async () => {
    const f = vi.fn(
      async () => new Response(JSON.stringify({ choices: [{ message: { content: 'LINE_0:\nLINE_1: B' } }] })),
    );
    expect(await new OpenAITranslator({ apiKey: 'k', fetchImpl: f }).translate(segs, { to: 'es' })).toEqual([
      'Hello',
      'B',
    ]);
    const g = vi.fn(async () => new Response(JSON.stringify({})));
    expect(await new OpenAITranslator({ apiKey: 'k', fetchImpl: g }).translate(segs, { to: 'es' })).toEqual([
      'Hello',
      'Goodbye',
    ]);
  });

  it('lines numbered outside the batch are ignored', async () => {
    const f = vi.fn(
      async () => new Response(JSON.stringify({ choices: [{ message: { content: 'LINE_5: X\nLINE_1: B' } }] })),
    );
    expect(await new OpenAITranslator({ apiKey: 'k', fetchImpl: f }).translate(segs, { to: 'es' })).toEqual([
      'Hello',
      'B',
    ]);
  });

  it('a blank key is an auth error before any request', async () => {
    const f = vi.fn();
    await expect(
      new OpenAITranslator({ apiKey: '  ', fetchImpl: f }).translate(segs, { to: 'es' }),
    ).rejects.toMatchObject({ kind: 'auth', message: 'Enter your OpenAI API key first.' });
    expect(f).not.toHaveBeenCalled();
  });

  it('maps HTTP failures: 429 rate-limit, other non-OK bad-request', async () => {
    const st = (status: number) => vi.fn(async () => new Response('{}', { status }));
    await expect(
      new OpenAITranslator({ apiKey: 'k', fetchImpl: st(429) }).translate(segs, { to: 'es' }),
    ).rejects.toMatchObject({ kind: 'rate-limit' });
    await expect(
      new OpenAITranslator({ apiKey: 'k', fetchImpl: st(500) }).translate(segs, { to: 'es' }),
    ).rejects.toMatchObject({ kind: 'bad-request', message: 'OpenAI error 500 while translating.' });
  });

  it('a failed request is a network error, or aborted when the signal fired', async () => {
    const boom = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(
      new OpenAITranslator({ apiKey: 'k', fetchImpl: boom }).translate(segs, { to: 'es' }),
    ).rejects.toMatchObject({ kind: 'network' });
    const ac = new AbortController();
    const abortingFetch = vi.fn(async () => {
      ac.abort();
      throw new DOMException('aborted', 'AbortError');
    });
    await expect(
      new OpenAITranslator({ apiKey: 'k', fetchImpl: abortingFetch }).translate(segs, { to: 'es', signal: ac.signal }),
    ).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('stops before the next batch once aborted', async () => {
    const ac = new AbortController();
    const f = echo();
    f.mockImplementationOnce(async (url, init) => {
      ac.abort();
      return echo()(url, init);
    });
    await expect(
      new OpenAITranslator({ apiKey: 'k', fetchImpl: f as unknown as typeof fetch }).translate(many(41), {
        to: 'es',
        signal: ac.signal,
      }),
    ).rejects.toMatchObject({ kind: 'aborted' });
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('LocalTranslator characterisation', () => {
  const tag = (pair: string) => async (xs: string[]) => xs.map((x) => `${pair}:${x}`);
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ start: i, end: i + 1, text: `t${i}` }));
  afterEach(() => {
    delete (globalThis as { __VTT_TRANSLATE_FACTORY__?: unknown }).__VTT_TRANSLATE_FACTORY__;
  });

  it('returns the text unchanged, loading nothing, when source and target match (unknown source counts as English)', async () => {
    const factory = vi.fn();
    const t = new LocalTranslator(factory);
    expect(await t.translate(segs, { from: 'fr', to: 'fr' })).toEqual(['Hello', 'Goodbye']);
    expect(await t.translate(segs, { to: 'en' })).toEqual(['Hello', 'Goodbye']);
    expect(await t.translate(segs, { from: 'auto', to: 'en' })).toEqual(['Hello', 'Goodbye']);
    expect(factory).not.toHaveBeenCalled();
  });

  it('runs in batches of 8 and maps progress across both hops', async () => {
    const calls: Array<[string, number]> = [];
    const t = new LocalTranslator(async ({ pair }) => async (xs) => {
      calls.push([pair, xs.length]);
      return tag(pair)(xs);
    });
    const seen: Array<[string, number | null, string]> = [];
    const out = await t.translate(many(10), {
      from: 'de',
      to: 'fr',
      onProgress: (p) => seen.push([p.phase, p.fraction, p.message]),
    });
    expect(out[9]).toBe('en-fr:de-en:t9');
    expect(calls).toEqual([
      ['de-en', 8],
      ['de-en', 2],
      ['en-fr', 8],
      ['en-fr', 2],
    ]);
    expect(seen).toEqual([
      ['download', 0, 'Loading translation model de-en (≈ 75 MB, cached after first use)…'],
      ['transcribe', 0, 'Translating to French… 0 of 10'],
      ['transcribe', 0.4, 'Translating to French… 8 of 10'],
      ['download', 0, 'Loading translation model en-fr (≈ 75 MB, cached after first use)…'],
      ['transcribe', 0.5, 'Translating to French… 0 of 10'],
      ['transcribe', 0.9, 'Translating to French… 8 of 10'],
      ['transcribe', 1, 'Done'],
    ]);
  });

  it('averages per-file download fractions for each pair', async () => {
    const seen: Array<[number | null, string]> = [];
    const t = new LocalTranslator(async ({ pair, onFile }) => {
      onFile('m.onnx', null);
      onFile('m.onnx', 0.3);
      onFile('t.json', 0.9);
      return tag(pair);
    });
    await t.translate(segs, {
      from: 'en',
      to: 'it',
      onProgress: (p) => p.phase === 'download' && seen.push([p.fraction, p.message]),
    });
    expect(seen).toEqual([
      [0, 'Loading translation model en-it (≈ 75 MB, cached after first use)…'],
      [null, 'Downloading translation model… '],
      [0.3, 'Downloading translation model… 30%'],
      [0.6, 'Downloading translation model… 60%'],
    ]);
  });

  it('caches each pair model until disposed, and forgets a pair that failed to load', async () => {
    const factory = vi
      .fn()
      .mockRejectedValueOnce('offline')
      .mockImplementation(async ({ pair }) => tag(pair));
    const t = new LocalTranslator(factory);
    await expect(t.translate(segs, { from: 'en', to: 'es' })).rejects.toThrow(
      'No on-device translation model for en → es could be loaded (offline). Try OpenAI mode, which supports every language.',
    );
    await t.translate(segs, { from: 'en', to: 'es' });
    await t.translate(segs, { from: 'en', to: 'es' });
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('stops between batches when aborted', async () => {
    const ac = new AbortController();
    const run = vi.fn(async (xs: string[]) => {
      ac.abort();
      return xs;
    });
    await expect(
      new LocalTranslator(async () => run).translate(many(9), { from: 'en', to: 'es', signal: ac.signal }),
    ).rejects.toMatchObject({ kind: 'aborted' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('uses the global test factory when constructed without one', async () => {
    const factory = vi.fn(async ({ pair }: { pair: string }) => tag(pair));
    (globalThis as { __VTT_TRANSLATE_FACTORY__?: unknown }).__VTT_TRANSLATE_FACTORY__ = factory;
    expect(await new LocalTranslator().translate([segs[0]], { from: 'en', to: 'es' })).toEqual(['en-es:Hello']);
  });

  it('dispose ignores pairs that failed or have no dispose hook, and keeps freeing the rest', async () => {
    const freed = vi.fn();
    const t = new LocalTranslator(async ({ pair }) =>
      Object.assign(tag(pair), {
        dispose: pair === 'de-en' ? () => Promise.reject(new Error('x')) : freed,
      }),
    );
    await t.translate(segs, { from: 'de', to: 'fr' });
    await expect(t.dispose()).resolves.toBeUndefined();
    expect(freed).toHaveBeenCalledTimes(1);
    const bare = new LocalTranslator(async ({ pair }) => tag(pair));
    await bare.translate(segs, { from: 'en', to: 'es' });
    await expect(bare.dispose()).resolves.toBeUndefined();
  });
});

describe('canTranslateLocally', () => {
  it('is true when every hop has a published Opus-MT model', () => {
    expect(canTranslateLocally('en', 'fr')).toBe(true);
    expect(canTranslateLocally('de', 'en')).toBe(true);
    expect(canTranslateLocally('de', 'fr')).toBe(true); // de-en then en-fr
    expect(canTranslateLocally('ja', 'en')).toBe(true);
  });
  it('is false when a hop has no published model (Portuguese, and Japanese as a target)', () => {
    expect(canTranslateLocally('en', 'pt')).toBe(false);
    expect(canTranslateLocally('pt', 'en')).toBe(false);
    expect(canTranslateLocally('en', 'ja')).toBe(false);
    expect(canTranslateLocally('fr', 'pt')).toBe(false); // second hop en-pt
    expect(canTranslateLocally('pt', 'fr')).toBe(false); // first hop pt-en
  });
});

describe('localTargets', () => {
  const codes = (from: string) => localTargets(from).map(([c]) => c);
  it('lists only the languages an on-device model can reach, keeping the names', () => {
    expect(codes('en')).toEqual(['en', 'es', 'fr', 'de', 'it', 'nl', 'zh', 'ar', 'hi', 'ru']);
    expect(localTargets('en')[1]).toEqual(['es', 'Spanish']);
  });
  it('drops Portuguese and Japanese from English, and everything routed through Portuguese', () => {
    expect(codes('en')).not.toContain('pt');
    expect(codes('en')).not.toContain('ja');
    expect(codes('pt')).toEqual(['pt']);
  });
  it('treats an unknown or automatic source as English, like the translator does', () => {
    expect(codes('auto')).toEqual(codes('en'));
    expect(codes('')).toEqual(codes('en'));
  });
  it('can reach Japanese-source and non-English-source languages via English', () => {
    expect(codes('ja')).toContain('fr');
    expect(codes('de')).not.toContain('ja');
  });
});
