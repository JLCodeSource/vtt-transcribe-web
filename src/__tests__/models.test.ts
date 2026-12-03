import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_MODELS } from '../lib/local';
import { EMBEDDING_MODEL, SEGMENTATION_MODEL } from '../lib/diarize';
import { LANGUAGES } from '../lib/languages';
import { hopsFor } from '../lib/translate';
import { opusMtId, pinnedRevision } from '../lib/models';

const SHA = /^[0-9a-f]{40}$/;

describe('model sources are pinned', () => {
  it('every Whisper and diarization model has a full commit revision', () => {
    for (const id of [...LOCAL_MODELS.map((m) => m.hfId), SEGMENTATION_MODEL, EMBEDDING_MODEL])
      expect(pinnedRevision(id), id).toMatch(SHA);
  });

  it('only fixed Hugging Face org/name ids are ever built from a language pair', () => {
    expect(opusMtId('en-fr')).toBe('Xenova/opus-mt-en-fr');
    for (const bad of ['en-fr/../../evil/x', 'en_fr', 'https://evil.test/x', 'EN-fr', '', 'en-fr-de', 'a b-fr'])
      expect(() => opusMtId(bad), bad).toThrow(/language pair/i);
  });
});

/** Pairs the language list offers that Xenova has not published (no such repo upstream), so they cannot be pinned. */
const NOT_UPSTREAM = ['en-pt', 'pt-en', 'en-ja'];

/** Every Opus-MT pair the app can ask for: any language to any other, non-English pairs routed through English. */
function offeredPairs(): string[] {
  const out = new Set<string>();
  for (const [from] of LANGUAGES)
    for (const [to] of LANGUAGES) {
      if (from === to) continue;
      for (const hop of hopsFor(from, to)) out.add(hop);
    }
  return [...out];
}

describe('Opus-MT translation models are pinned', () => {
  it('enumerates 22 offered pairs, pivoting through English', () => {
    const pairs = offeredPairs();
    expect(pairs).toHaveLength(22);
    expect(pairs).toContain('de-en');
    expect(pairs).toContain('en-hi');
  });

  it('every offered pair that exists upstream has a full commit revision', () => {
    for (const pair of offeredPairs().filter((p) => !NOT_UPSTREAM.includes(p)))
      expect(pinnedRevision(`Xenova/opus-mt-${pair}`), pair).toMatch(SHA);
  });
});

describe('an unpinned Opus-MT pair is refused', () => {
  it('opusMtId throws for a well-formed pair without a pinned revision', () => {
    for (const pair of [...NOT_UPSTREAM, 'en-xx', 'fr-de'])
      expect(() => opusMtId(pair), pair).toThrow(/no pinned revision/i);
  });

  it('opusMtId accepts every pinned pair', () => {
    for (const pair of offeredPairs().filter((p) => !NOT_UPSTREAM.includes(p)))
      expect(opusMtId(pair)).toBe(`Xenova/opus-mt-${pair}`);
  });
});

describe('the on-device pipeline requests the pinned revision', () => {
  afterEach(() => vi.resetModules());
  it('passes revision to transformers.js for Whisper', async () => {
    const pipeline = vi.fn().mockResolvedValue(Object.assign(() => ({}), {}));
    vi.doMock('@huggingface/transformers', () => ({
      pipeline,
      env: { backends: { onnx: { wasm: {} } } },
    }));
    const { defaultFactory } = await import('../lib/local');
    await defaultFactory({ hfId: 'onnx-community/whisper-base', device: 'wasm', onFile: () => {} });
    expect(pipeline).toHaveBeenCalledWith(
      'automatic-speech-recognition',
      'onnx-community/whisper-base',
      expect.objectContaining({ revision: expect.stringMatching(SHA) }),
    );
  });
});
