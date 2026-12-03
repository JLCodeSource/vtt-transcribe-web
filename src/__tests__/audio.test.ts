import { afterEach, describe, expect, it, vi } from 'vitest';
import { chunkPcm, decodeToMono16k, encodeWav } from '../lib/audio';

describe('chunkPcm', () => {
  it('splits into windows with offsets', () => {
    const pcm = new Float32Array(16000 * 25);
    const c = chunkPcm(pcm, 10);
    expect(c.map((x) => x.offset)).toEqual([0, 10, 20]);
    expect(c.map((x) => x.samples.length)).toEqual([160000, 160000, 80000]);
  });
  it('empty input yields no chunks', () => {
    expect(chunkPcm(new Float32Array(0), 10)).toEqual([]);
  });
});

describe('encodeWav', () => {
  it('writes a valid 16 kHz mono 16-bit header and clamps samples', async () => {
    const blob = encodeWav(new Float32Array([0, 1, -1, 2]));
    const v = new DataView(await blob.arrayBuffer());
    expect(blob.size).toBe(44 + 8);
    expect(String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3))).toBe('RIFF');
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getInt16(46, true)).toBe(32767);
    expect(v.getInt16(48, true)).toBe(-32768);
    expect(v.getInt16(50, true)).toBe(32767); // clamped
  });
});

describe('chunkPcm edge cases', () => {
  it('a window shorter than one sample still advances one sample at a time', () => {
    const c = chunkPcm(new Float32Array(3), 0);
    expect(c.map((x) => x.samples.length)).toEqual([1, 1, 1]);
    expect(c.map((x) => x.offset)).toEqual([0, 1 / 16000, 2 / 16000]);
  });
  it('fractional window lengths round down to whole samples', () => {
    const c = chunkPcm(new Float32Array(10), 0.25, 10); // 2.5 → 2 samples
    expect(c.map((x) => x.samples.length)).toEqual([2, 2, 2, 2, 2]);
  });
  it('input exactly one window long yields one chunk', () => {
    expect(chunkPcm(new Float32Array(16000 * 30), 30)).toHaveLength(1);
  });
  it('honours a custom sample rate for offsets', () => {
    expect(chunkPcm(new Float32Array(8), 1, 4).map((x) => x.offset)).toEqual([0, 1]);
  });
  it('chunks are views over the input, not copies', () => {
    const pcm = new Float32Array(4);
    chunkPcm(pcm, 1, 2)[1].samples[0] = 0.5;
    expect(pcm[2]).toBe(0.5);
  });
});

describe('encodeWav edge cases', () => {
  it('an empty input is a bare 44-byte header', async () => {
    const v = new DataView(await encodeWav(new Float32Array(0)).arrayBuffer());
    expect(v.byteLength).toBe(44);
    expect(v.getUint32(4, true)).toBe(36);
    expect(v.getUint32(40, true)).toBe(0);
  });
  it('writes the given rate and byte rate', async () => {
    const v = new DataView(await encodeWav(new Float32Array(1), 8000).arrayBuffer());
    expect(v.getUint32(24, true)).toBe(8000);
    expect(v.getUint32(28, true)).toBe(16000);
  });
  it('scales negative and positive halves differently (0x8000 vs 0x7fff)', async () => {
    const v = new DataView(await encodeWav(new Float32Array([0.5, -0.5])).arrayBuffer());
    expect(v.getInt16(44, true)).toBe(16383); // 0.5 * 32767, truncated
    expect(v.getInt16(46, true)).toBe(-16384);
  });
});

describe('decodeToMono16k (fake Web Audio)', () => {
  const decoded = { duration: 1.5 } as AudioBuffer;
  function install(o: { decode?: () => Promise<AudioBuffer>; webkit?: boolean; offline?: boolean } = {}) {
    const close = vi.fn(async () => {});
    const rendered = new Float32Array([0.1, 0.2]);
    const offlineArgs: number[][] = [];
    const src = { buffer: null as unknown, connect: vi.fn(), start: vi.fn() };
    class Ctx {
      decodeAudioData = vi.fn(o.decode ?? (async () => decoded));
      close = close;
    }
    class Offline {
      destination = {};
      constructor(...a: number[]) {
        offlineArgs.push(a);
      }
      createBufferSource = () => src;
      startRendering = async () => ({ getChannelData: (n: number) => (n === 0 ? rendered : null) });
    }
    vi.stubGlobal(o.webkit ? 'webkitAudioContext' : 'AudioContext', Ctx);
    if (o.webkit) vi.stubGlobal('AudioContext', undefined);
    if (o.offline !== false) vi.stubGlobal('OfflineAudioContext', Offline);
    else vi.stubGlobal('OfflineAudioContext', undefined);
    return { close, rendered, offlineArgs, src };
  }
  afterEach(() => vi.unstubAllGlobals());

  it('renders mono at 16 kHz for the decoded duration and returns channel 0', async () => {
    const f = install();
    const out = await decodeToMono16k(new Blob(['x']));
    expect(out).toBe(f.rendered);
    expect(f.offlineArgs).toEqual([[1, 24000, 16000]]);
    expect(f.src.buffer).toBe(decoded);
    expect(f.src.start).toHaveBeenCalled();
    expect(f.close).toHaveBeenCalledTimes(1);
  });
  it('renders at least one frame for a zero-length file', async () => {
    const f = install({ decode: async () => ({ duration: 0 }) as AudioBuffer });
    await decodeToMono16k(new Blob(['x']));
    expect(f.offlineArgs[0][1]).toBe(1);
  });
  it('falls back to webkitAudioContext', async () => {
    const f = install({ webkit: true });
    await expect(decodeToMono16k(new Blob(['x']))).resolves.toBe(f.rendered);
  });
  it('a missing OfflineAudioContext is a decode error', async () => {
    install({ offline: false });
    await expect(decodeToMono16k(new Blob(['x']))).rejects.toMatchObject({ kind: 'decode', name: 'EngineError' });
  });
  it('no AudioContext at all is a decode error', async () => {
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);
    await expect(decodeToMono16k(new Blob(['x']))).rejects.toThrow(/Web Audio API missing/);
  });
  it('an undecodable file is a decode error and the context is still closed', async () => {
    const f = install({
      decode: async () => {
        throw new Error('EncodingError');
      },
    });
    await expect(decodeToMono16k(new Blob(['x']))).rejects.toThrow(/could not decode that file/);
    expect(f.close).toHaveBeenCalledTimes(1);
  });
});
