import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The default factories are the only code that touches transformers.js. Unit tests replace the module with a fake
 * so they pin how the factories call it and adapt its results, without downloading or running any model.
 */
type ProgressEvent = { status: string; file?: string; progress?: number };
type Opts = { progress_callback?: (e: ProgressEvent) => void; [k: string]: unknown };

const env = () => ({ allowLocalModels: true, backends: { onnx: { wasm: {} as { wasmPaths?: unknown } } } });

/** Fires the usual sequence of loader events through a progress_callback. */
function emitDownload(o: Opts, file: string) {
  o.progress_callback?.({ status: 'initiate', file });
  o.progress_callback?.({ status: 'progress', file, progress: 40 });
  o.progress_callback?.({ status: 'progress', file }); // no percentage yet
  o.progress_callback?.({ status: 'done', file });
  o.progress_callback?.({ status: 'progress' }); // no file: ignored
}

afterEach(() => {
  vi.doUnmock('@huggingface/transformers');
  vi.resetModules();
});

describe('diarize defaultModelsFactory', () => {
  async function load() {
    const fakeEnv = env();
    const segDispose = vi.fn(async () => {});
    const embDispose = vi.fn(async () => {});
    const segProc = Object.assign(
      vi.fn(async (s: Float32Array) => ({ seg: s.length })),
      {
        post_process_speaker_diarization: vi.fn(() => [
          [
            { id: 0, start: 0, end: 1 },
            { id: 2, start: 1, end: 3 },
            { id: 5, start: 2, end: 4 },
          ],
        ]),
      },
    );
    const segModel = Object.assign(
      vi.fn(async () => ({ logits: 'L' })),
      { dispose: segDispose },
    );
    const embProc = vi.fn(async (s: Float32Array) => ({ emb: s.length }));
    const embModel = Object.assign(
      vi.fn(async () => ({ embeddings: { data: [0.5, 0.25] } })),
      { dispose: embDispose },
    );
    const calls: Array<[string, string, Opts]> = [];
    const fp =
      (kind: string, result: unknown) =>
      async (id: string, o: Opts): Promise<unknown> => {
        calls.push([kind, id, o]);
        emitDownload(o, `${kind}.onnx`);
        return result;
      };
    let procs = 0;
    vi.doMock('@huggingface/transformers', () => ({
      env: fakeEnv,
      AutoProcessor: { from_pretrained: (id: string, o: Opts) => fp('proc', procs++ ? embProc : segProc)(id, o) },
      AutoModelForAudioFrameClassification: { from_pretrained: fp('seg', segModel) },
      AutoModel: { from_pretrained: fp('emb', embModel) },
    }));
    const mod = await import('../lib/diarize');
    const onFile = vi.fn();
    const models = await mod.defaultModelsFactory({ onFile });
    return { mod, models, onFile, calls, fakeEnv, segProc, segModel, embModel, segDispose, embDispose };
  }

  it('locks down transformers.js and loads all four parts at the pinned revisions, models quantised to q8', async () => {
    const { mod, calls, fakeEnv } = await load();
    expect(fakeEnv.allowLocalModels).toBe(false);
    expect(fakeEnv.backends.onnx.wasm.wasmPaths).toMatch(/\/ort\/$/);
    expect(calls.map(([k, id, o]) => [k, id, o.dtype])).toEqual([
      ['proc', mod.SEGMENTATION_MODEL, undefined],
      ['seg', mod.SEGMENTATION_MODEL, 'q8'],
      ['proc', mod.EMBEDDING_MODEL, undefined],
      ['emb', mod.EMBEDDING_MODEL, 'q8'],
    ]);
    for (const [, , o] of calls) expect(o.revision).toMatch(/^[0-9a-f]{40}$/);
  });

  it('maps loader events to per-file fractions: initiate is 0, progress is percent/100, missing percent is 0', async () => {
    const { onFile } = await load();
    expect(onFile.mock.calls.slice(0, 3)).toEqual([
      ['proc.onnx', 0],
      ['proc.onnx', 0.4],
      ['proc.onnx', 0],
    ]);
    expect(onFile).toHaveBeenCalledTimes(12); // 3 per part; 'done' and file-less events are ignored
  });

  it('speechSpans keeps every non-silence class (0 is silence) with its id', async () => {
    const { models, segProc } = await load();
    const spans = await models.speechSpans(new Float32Array(7));
    expect(spans).toEqual([
      { start: 1, end: 3, id: 2 },
      { start: 2, end: 4, id: 5 },
    ]);
    expect(segProc.post_process_speaker_diarization).toHaveBeenCalledWith('L', 7);
  });

  it('embed returns the embedding tensor data as a Float32Array', async () => {
    const { models } = await load();
    const e = await models.embed(new Float32Array(3));
    expect(e).toBeInstanceOf(Float32Array);
    expect(Array.from(e)).toEqual([0.5, 0.25]);
  });

  it('dispose frees both models', async () => {
    const { models, segDispose, embDispose } = await load();
    await models.dispose?.();
    expect(segDispose).toHaveBeenCalledTimes(1);
    expect(embDispose).toHaveBeenCalledTimes(1);
  });
});

describe('local defaultFactory (Whisper)', () => {
  async function load(o: {
    device: 'webgpu' | 'wasm';
    langToId?: Record<string, number>;
    logits?: number[];
    getData?: boolean;
  }) {
    const fakeEnv = env();
    const model = Object.assign(
      vi.fn(async (_inputs: Record<string, unknown>) => ({
        logits: {
          dims: [1, 1, 5],
          data: o.getData ? [] : (o.logits ?? []),
          ...(o.getData ? { getData: async () => o.logits ?? [] } : {}),
        },
      })),
      { generation_config: { decoder_start_token_id: 50258, lang_to_id: o.langToId } },
    );
    const processor = vi.fn(async (a: Float32Array) => ({ input_features: `F${a.length}` }));
    const asr = Object.assign(
      vi.fn(async () => ({ text: 'x' })),
      { model, processor },
    );
    const pipeline = vi.fn(async (_task: string, _id: string, opts: Opts) => {
      emitDownload(opts, 'decoder.onnx');
      return asr;
    });
    class Tensor {
      constructor(
        readonly type: string,
        readonly data: BigInt64Array,
        readonly dims: number[],
      ) {}
    }
    vi.doMock('@huggingface/transformers', () => ({ env: fakeEnv, pipeline, Tensor }));
    const { defaultFactory } = await import('../lib/local');
    const onFile = vi.fn();
    const pipe = await defaultFactory({ hfId: 'onnx-community/whisper-tiny', device: o.device, onFile });
    return { pipe, pipeline, onFile, model, processor, fakeEnv };
  }

  it('asks for fp32 encoder and q4 decoder on WebGPU, q8 for both on WASM', async () => {
    const gpu = await load({ device: 'webgpu' });
    expect(gpu.pipeline.mock.calls[0][2]).toMatchObject({
      device: 'webgpu',
      dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
    });
    vi.resetModules();
    const cpu = await load({ device: 'wasm' });
    expect(cpu.pipeline.mock.calls[0][2]).toMatchObject({
      device: 'wasm',
      dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
    });
    expect(cpu.fakeEnv.allowLocalModels).toBe(false);
  });

  it('maps loader events the same way as the speaker models', async () => {
    const { onFile } = await load({ device: 'wasm' });
    expect(onFile.mock.calls).toEqual([
      ['decoder.onnx', 0],
      ['decoder.onnx', 0.4],
      ['decoder.onnx', 0],
    ]);
  });

  it('detectLanguage says English for an English-only model without running it', async () => {
    const { pipe, model } = await load({ device: 'wasm' });
    expect(await pipe.detectLanguage!(new Float32Array(10))).toBe('en');
    expect(model).not.toHaveBeenCalled();
  });

  it('detectLanguage runs one decoder step on the first 30 s and picks the best language token', async () => {
    const { pipe, model, processor } = await load({
      device: 'wasm',
      langToId: { '<|en|>': 1, '<|fr|>': 3, '<|de|>': 4 },
      logits: [9, 0.1, 9, 0.7, 0.2],
    });
    expect(await pipe.detectLanguage!(new Float32Array(16000 * 45))).toBe('fr');
    expect(processor.mock.calls[0][0].length).toBe(16000 * 30);
    const inputs = model.mock.calls[0][0] as { input_features: string; decoder_input_ids: { data: BigInt64Array } };
    expect(inputs.input_features).toBe(`F${16000 * 30}`);
    expect(Array.from(inputs.decoder_input_ids.data)).toEqual([50258n]);
  });

  it('detectLanguage reads logits through getData when the tensor lives on the GPU', async () => {
    const { pipe } = await load({
      device: 'webgpu',
      langToId: { '<|en|>': 0, '<|ja|>': 1 },
      logits: [0.1, 0.9],
      getData: true,
    });
    expect(await pipe.detectLanguage!(new Float32Array(100))).toBe('ja');
  });
});

describe('translate defaultPairFactory (Opus-MT)', () => {
  async function load() {
    const fakeEnv = env();
    const dispose = vi.fn(async () => {});
    const t = Object.assign(
      vi.fn(async (xs: string[]) => xs.map((x) => ({ translation_text: `<${x}>` }))),
      { dispose },
    );
    const pipeline = vi.fn(async (_task: string, _id: string, opts: Opts) => {
      emitDownload(opts, 'model.onnx');
      return t;
    });
    vi.doMock('@huggingface/transformers', () => ({ env: fakeEnv, pipeline }));
    const { defaultPairFactory } = await import('../lib/translate');
    const onFile = vi.fn();
    const run = await defaultPairFactory({ pair: 'en-fr', onFile });
    return { run, t, pipeline, onFile, dispose, fakeEnv };
  }

  it('loads the validated Opus-MT pair, quantised to q8, after locking down transformers.js', async () => {
    const { pipeline, fakeEnv } = await load();
    expect(pipeline.mock.calls[0].slice(0, 2)).toEqual(['translation', 'Xenova/opus-mt-en-fr']);
    expect(pipeline.mock.calls[0][2]).toMatchObject({ dtype: 'q8' });
    expect(fakeEnv.allowLocalModels).toBe(false);
  });

  it('requests the pinned revision of the pair model', async () => {
    const { pipeline } = await load();
    expect(pipeline.mock.calls[0][2]).toMatchObject({ revision: '28726206f80896b90035bd99cccd5cc1e151f916' });
  });

  it('refuses a well-formed pair with no pinned revision before loading anything', async () => {
    const pipeline = vi.fn();
    vi.doMock('@huggingface/transformers', () => ({ env: env(), pipeline }));
    const { defaultPairFactory } = await import('../lib/translate');
    await expect(defaultPairFactory({ pair: 'en-pt', onFile: () => {} })).rejects.toThrow(/no pinned revision/i);
    expect(pipeline).not.toHaveBeenCalled();
  });

  it('reports only progress events: unlike the other factories, initiate is not reported as 0', async () => {
    const { onFile } = await load();
    expect(onFile.mock.calls).toEqual([
      ['model.onnx', 0.4],
      ['model.onnx', 0],
    ]);
  });

  it('translates a batch with a 256-token cap and returns the texts in order', async () => {
    const { run, t } = await load();
    expect(await run(['a', 'b'])).toEqual(['<a>', '<b>']);
    expect(t).toHaveBeenCalledWith(['a', 'b'], { max_new_tokens: 256 });
  });

  it('dispose frees the pipeline', async () => {
    const { run, dispose } = await load();
    await run.dispose?.();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('rejects a malformed pair before loading anything', async () => {
    const pipeline = vi.fn();
    vi.doMock('@huggingface/transformers', () => ({ env: env(), pipeline }));
    const { defaultPairFactory } = await import('../lib/translate');
    await expect(defaultPairFactory({ pair: '../x', onFile: () => {} })).rejects.toThrow(/language pair/);
    expect(pipeline).not.toHaveBeenCalled();
  });
});
