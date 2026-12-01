import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_MODELS } from '../lib/local';
import { EMBEDDING_MODEL, SEGMENTATION_MODEL } from '../lib/diarize';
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
