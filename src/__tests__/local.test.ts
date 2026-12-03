import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalEngine, hasWebGpu, webGpuUsable, type PipelineFactory } from '../lib/local';
import type { Progress } from '../lib/types';

const pcm = () => Promise.resolve(new Float32Array(16000 * 65)); // 3 windows

function stub() {
  const asr = vi
    .fn()
    .mockResolvedValueOnce({ text: 'a', chunks: [{ text: ' one ', timestamp: [0, 2] }] })
    .mockResolvedValueOnce({ text: 'b', chunks: [{ text: 'two', timestamp: [1, null] }] })
    .mockResolvedValueOnce({ text: ' tail ' });
  const factory: PipelineFactory = vi.fn(async ({ onFile }) => {
    onFile('encoder.onnx', 0.5);
    onFile('decoder.onnx', 1);
    return asr;
  });
  return { asr, factory };
}

describe('LocalEngine', () => {
  it('transcribes windows, offsets timestamps, reports progress and lazy-loads once', async () => {
    const { asr, factory } = stub();
    const e = new LocalEngine({ factory, decode: pcm, device: 'wasm', model: 'tiny' });
    const prog = vi.fn();
    const out = await e.transcribe(new Blob(['x']), { onProgress: prog, language: 'de' });
    expect(out).toEqual([
      { start: 0, end: 2, text: 'one' },
      { start: 31, end: 60, text: 'two' }, // null end → window end
      { start: 60, end: 65, text: 'tail' }, // no chunks → window text
    ]);
    expect(asr.mock.calls[0][1]).toMatchObject({ return_timestamps: true, language: 'de' });
    expect(factory).toHaveBeenCalledWith(
      expect.objectContaining({ hfId: 'onnx-community/whisper-tiny', device: 'wasm' }),
    );
    const phases = prog.mock.calls.map((c) => c[0].phase);
    expect(phases).toContain('download');
    expect(phases).toContain('transcribe');
    expect(prog.mock.calls.at(-1)![0].fraction).toBe(1);
    asr.mockResolvedValue({ text: '', chunks: [] });
    await e.transcribe(new Blob(['x']));
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('omits language when auto', async () => {
    const { asr, factory } = stub();
    await new LocalEngine({ factory, decode: pcm, device: 'wasm' }).transcribe(new Blob(['x']), { language: 'auto' });
    expect(asr.mock.calls[0][1]).not.toHaveProperty('language');
  });

  it('falls back from WebGPU to WASM when the GPU model fails to load', async () => {
    const factory = vi
      .fn()
      .mockRejectedValueOnce(new Error('no adapter'))
      .mockResolvedValueOnce(vi.fn().mockResolvedValue({ text: 'ok' }));
    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({}) } });
    const e = new LocalEngine({ factory, decode: () => Promise.resolve(new Float32Array(100)) });
    const out = await e.transcribe(new Blob(['x']));
    expect(out[0].text).toBe('ok');
    expect(factory.mock.calls.map((c) => c[0].device)).toEqual(['webgpu', 'wasm']);
    expect(e.device).toBe('wasm');
    vi.unstubAllGlobals();
  });

  it('skips WebGPU when no adapter is available', async () => {
    const factory = vi.fn().mockResolvedValue(vi.fn().mockResolvedValue({ text: 'ok' }));
    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => null } });
    const e = new LocalEngine({ factory, decode: () => Promise.resolve(new Float32Array(100)) });
    await e.transcribe(new Blob(['x']));
    expect(factory.mock.calls.map((c) => c[0].device)).toEqual(['wasm']);
    vi.unstubAllGlobals();
  });

  it('surfaces load failure as EngineError', async () => {
    const factory = vi.fn().mockRejectedValue(new Error('boom'));
    await expect(new LocalEngine({ factory, decode: pcm, device: 'wasm' }).transcribe(new Blob(['x']))).rejects.toThrow(
      /boom/,
    );
  });

  it('stops when aborted', async () => {
    const { factory } = stub();
    const ac = new AbortController();
    ac.abort();
    await expect(
      new LocalEngine({ factory, decode: pcm, device: 'wasm' }).transcribe(new Blob(['x']), { signal: ac.signal }),
    ).rejects.toMatchObject({ kind: 'aborted' });
  });

  describe('language detection', () => {
    const mk = (detect: (a: Float32Array) => Promise<string>) => {
      const asr = Object.assign(
        vi.fn().mockResolvedValue({ text: 'x', chunks: [{ text: 'bonjour', timestamp: [0, 1] }] }),
        {
          detectLanguage: vi.fn(detect),
        },
      );
      return { asr, factory: vi.fn().mockResolvedValue(asr) as unknown as PipelineFactory };
    };

    it('detects the language when set to auto and uses it for every window', async () => {
      const { asr, factory } = mk(async () => 'fr');
      const e = new LocalEngine({ factory, decode: pcm, device: 'wasm' });
      await e.transcribe(new Blob(['x']), { language: 'auto' });
      expect(asr.detectLanguage).toHaveBeenCalledTimes(1);
      expect(e.detectedLanguage).toBe('fr');
      expect(asr.mock.calls.every((c) => c[1].language === 'fr')).toBe(true);
    });

    it('does not detect when the user picked a language', async () => {
      const { asr, factory } = mk(async () => 'fr');
      const e = new LocalEngine({ factory, decode: pcm, device: 'wasm' });
      await e.transcribe(new Blob(['x']), { language: 'de' });
      expect(asr.detectLanguage).not.toHaveBeenCalled();
      expect(e.detectedLanguage).toBeUndefined();
      expect(asr.mock.calls[0][1].language).toBe('de');
    });

    it('falls back to the model default if detection throws', async () => {
      const { asr, factory } = mk(async () => {
        throw new Error('boom');
      });
      const e = new LocalEngine({ factory, decode: pcm, device: 'wasm' });
      await e.transcribe(new Blob(['x']));
      expect(e.detectedLanguage).toBeUndefined();
      expect(asr.mock.calls[0][1]).not.toHaveProperty('language');
    });
  });
});

describe('LocalEngine characterisation', () => {
  const ok = () => vi.fn().mockResolvedValue({ text: 'ok' });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as { __VTT_PIPELINE_FACTORY__?: unknown }).__VTT_PIPELINE_FACTORY__;
  });

  it('webGpuUsable is false when probing the adapter throws, and when there is no navigator.gpu', async () => {
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: async () => {
          throw new Error('blocked');
        },
      },
    });
    expect(await webGpuUsable()).toBe(false);
    expect(hasWebGpu()).toBe(true); // the cheap hint only checks that the API exists
    vi.stubGlobal('navigator', {});
    expect(await webGpuUsable()).toBe(false);
    expect(hasWebGpu()).toBe(false);
  });

  it('maps progress: decode, load, download average, then transcribe i/n with the device, then done', async () => {
    const factory: PipelineFactory = async ({ onFile }) => {
      onFile('a.onnx', null);
      onFile('a.onnx', 0.2);
      onFile('b.onnx', 0.6);
      return ok();
    };
    const seen: Progress[] = [];
    await new LocalEngine({ factory, decode: pcm, device: 'wasm', model: 'small' }).transcribe(new Blob(['x']), {
      language: 'en',
      onProgress: (p) => seen.push(p),
    });
    expect(seen.map((p) => [p.phase, p.fraction, p.message])).toEqual([
      ['decode', null, 'Decoding audio in your browser…'],
      ['download', 0, 'Loading Small model (≈ 250 MB, cached after first use)…'],
      ['download', null, 'Downloading model… '],
      ['download', 0.2, 'Downloading model… 20%'],
      ['download', 0.4, 'Downloading model… 40%'],
      ['transcribe', 0, 'Transcribing 1 of 3… (CPU / WebAssembly)'],
      ['transcribe', 1 / 3, 'Transcribing 2 of 3… (CPU / WebAssembly)'],
      ['transcribe', 2 / 3, 'Transcribing 3 of 3… (CPU / WebAssembly)'],
      ['transcribe', 1, 'Done'],
    ]);
  });

  it('names the GPU in progress and reports detection before transcribing', async () => {
    const asr = Object.assign(ok(), { detectLanguage: async () => 'es' });
    const seen: string[] = [];
    await new LocalEngine({ factory: async () => asr, decode: pcm, device: 'webgpu' }).transcribe(new Blob(['x']), {
      onProgress: (p) => seen.push(p.message),
    });
    expect(seen).toContain('Detecting the spoken language…');
    expect(seen).toContain('Transcribing 1 of 3… (GPU)');
  });

  it('an unknown model id falls back to Base', async () => {
    const factory = vi.fn().mockResolvedValue(ok());
    await new LocalEngine({ factory, decode: pcm, device: 'wasm', model: 'huge' }).transcribe(new Blob(['x']));
    expect(factory.mock.calls[0][0].hfId).toBe('onnx-community/whisper-base');
  });

  it('takes the first result when the pipeline returns an array, and skips blank chunks', async () => {
    const asr = vi.fn().mockResolvedValue([
      {
        text: 'ignored when chunks exist',
        chunks: [
          { text: '  ', timestamp: [0, 1] },
          { text: 'hi', timestamp: [1, 2] },
        ],
      },
    ]);
    const out = await new LocalEngine({
      factory: async () => asr,
      decode: async () => new Float32Array(16000 * 3),
      device: 'wasm',
    }).transcribe(new Blob(['x']), { language: 'en' });
    expect(out).toEqual([{ start: 1, end: 2, text: 'hi' }]);
  });

  it('a window with no chunks and blank text adds nothing; empty audio yields no windows', async () => {
    const asr = vi.fn().mockResolvedValue({ text: '   ', chunks: [] });
    const e = new LocalEngine({ factory: async () => asr, decode: pcm, device: 'wasm' });
    expect(await e.transcribe(new Blob(['x']), { language: 'en' })).toEqual([]);
    const empty = new LocalEngine({
      factory: async () => asr,
      decode: async () => new Float32Array(0),
      device: 'wasm',
    });
    asr.mockClear();
    expect(await empty.transcribe(new Blob(['x']), { language: 'en' })).toEqual([]);
    expect(asr).not.toHaveBeenCalled();
  });

  it('stops between windows when aborted mid-run', async () => {
    const ac = new AbortController();
    const asr = vi.fn(async () => {
      ac.abort();
      return { text: 'x' };
    });
    await expect(
      new LocalEngine({ factory: async () => asr, decode: pcm, device: 'wasm' }).transcribe(new Blob(['x']), {
        language: 'en',
        signal: ac.signal,
      }),
    ).rejects.toMatchObject({ kind: 'aborted' });
    expect(asr).toHaveBeenCalledTimes(1);
  });

  it('reloads when the device changes; after a WASM load failure the next call tries again', async () => {
    const factory = vi.fn().mockRejectedValueOnce('flaky').mockResolvedValue(ok());
    const e = new LocalEngine({ factory, decode: pcm, device: 'wasm' });
    await expect(e.transcribe(new Blob(['x']), { language: 'en' })).rejects.toMatchObject({
      kind: 'engine',
      message: 'Could not load the on-device model: flaky',
    });
    await e.transcribe(new Blob(['x']), { language: 'en' });
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('after a WebGPU fallback the engine stays on WASM for later jobs (the fallback is sticky)', async () => {
    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({}) } });
    const factory = vi.fn().mockRejectedValueOnce(new Error('gpu')).mockResolvedValue(ok());
    const e = new LocalEngine({ factory, decode: pcm });
    await e.transcribe(new Blob(['x']), { language: 'en' });
    await e.dispose();
    await e.transcribe(new Blob(['x']), { language: 'en' });
    expect(factory.mock.calls.map((c) => c[0].device)).toEqual(['webgpu', 'wasm', 'wasm']);
  });

  it('a WebGPU load failure with the device forced is not retried on WASM', async () => {
    const factory = vi.fn().mockRejectedValue(new Error('gpu'));
    await expect(
      new LocalEngine({ factory, decode: pcm, device: 'webgpu' }).transcribe(new Blob(['x'])),
    ).rejects.toThrow('Could not load the on-device model: gpu');
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('uses the global test factory when none is given', async () => {
    const factory = vi.fn().mockResolvedValue(ok());
    (globalThis as { __VTT_PIPELINE_FACTORY__?: unknown }).__VTT_PIPELINE_FACTORY__ = factory;
    await new LocalEngine({ decode: pcm, device: 'wasm' }).transcribe(new Blob(['x']), { language: 'en' });
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('dispose is safe before any load and when freeing throws', async () => {
    await expect(new LocalEngine().dispose()).resolves.toBeUndefined();
    const asr = Object.assign(ok(), {
      dispose: () => {
        throw new Error('gone');
      },
    });
    const e = new LocalEngine({ factory: async () => asr, decode: pcm, device: 'wasm' });
    await e.transcribe(new Blob(['x']), { language: 'en' });
    await expect(e.dispose()).resolves.toBeUndefined();
  });
});
