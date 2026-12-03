import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_THRESHOLD, Diarizer, mergeSpans, type DiarizeModels, type RawSpan } from '../lib/diarize';
import type { Progress } from '../lib/types';

const RATE = 16000;
const pcm = (seconds: number) => new Float32Array(Math.round(seconds * RATE));

/** Fake models: spans per window (by call order), an embedding per call. */
function fake(spansPerWindow: RawSpan[][], embed?: (s: Float32Array, i: number) => Float32Array) {
  let w = 0;
  let e = 0;
  const embedded: Float32Array[] = [];
  const models: DiarizeModels = {
    speechSpans: vi.fn(async () => spansPerWindow[w++] ?? []),
    embed: vi.fn(async (s: Float32Array) => {
      embedded.push(s);
      return embed ? embed(s, e++) : Float32Array.from([1, 0]);
    }),
    dispose: vi.fn(),
  };
  return { models, embedded, factory: vi.fn(async () => models) };
}

describe('mergeSpans', () => {
  it('joins same-class spans within the gap, keeping the later end', () => {
    expect(
      mergeSpans([
        { start: 0, end: 1, id: 1 },
        { start: 1.25, end: 2, id: 1 },
      ]),
    ).toEqual([{ start: 0, end: 2, id: 1 }]);
  });
  it('the gap is inclusive; anything wider starts a new span', () => {
    expect(
      mergeSpans([
        { start: 0, end: 1, id: 1 },
        { start: 1.31, end: 2, id: 1 },
      ]),
    ).toHaveLength(2);
    expect(
      mergeSpans(
        [
          { start: 0, end: 1, id: 1 },
          { start: 2, end: 3, id: 1 },
        ],
        1,
      ),
    ).toEqual([{ start: 0, end: 3, id: 1 }]);
  });
  it('a contained span does not shorten the stretch', () => {
    expect(
      mergeSpans([
        { start: 0, end: 5, id: 1 },
        { start: 1, end: 2, id: 1 },
      ]),
    ).toEqual([{ start: 0, end: 5, id: 1 }]);
  });
  it('never joins different classes, but joins across one in between', () => {
    expect(
      mergeSpans([
        { start: 0, end: 1, id: 1 },
        { start: 1.1, end: 1.2, id: 2 },
        { start: 1.2, end: 2, id: 1 },
      ]),
    ).toEqual([
      { start: 0, end: 2, id: 1 },
      { start: 1.1, end: 1.2, id: 2 },
    ]);
  });
  it('sorts by start without mutating the input', () => {
    const input = [
      { start: 5, end: 6, id: 1 },
      { start: 0, end: 1, id: 1 },
    ];
    const copy = structuredClone(input);
    expect(mergeSpans(input).map((s) => s.start)).toEqual([0, 5]);
    expect(input).toEqual(copy);
  });
  it('spans without a class join each other', () => {
    expect(
      mergeSpans([
        { start: 0, end: 1 },
        { start: 1.2, end: 2 },
      ]),
    ).toEqual([{ start: 0, end: 2 }]);
  });
});

describe('Diarizer.run (fake models)', () => {
  afterEach(() => {
    delete (globalThis as { __VTT_DIARIZE_FACTORY__?: unknown }).__VTT_DIARIZE_FACTORY__;
  });

  it('segments in 30 s windows and offsets spans by the window start', async () => {
    const f = fake([[{ start: 1, end: 3, id: 1 }], [{ start: 2, end: 4, id: 1 }], [{ start: 0, end: 1, id: 2 }]]);
    const turns = await new Diarizer(f.factory).run(pcm(65));
    expect(f.models.speechSpans).toHaveBeenCalledTimes(3);
    expect(vi.mocked(f.models.speechSpans).mock.calls.map((c) => c[0].length)).toEqual([
      30 * RATE,
      30 * RATE,
      5 * RATE,
    ]);
    expect(turns.map((t) => [t.start, t.end])).toEqual([
      [1, 3],
      [32, 34],
      [60, 61],
    ]);
  });

  it('merges within a window before offsetting, and drops the local class id', async () => {
    const f = fake([
      [
        { start: 0, end: 1, id: 1 },
        { start: 1.2, end: 2, id: 1 },
      ],
    ]);
    const turns = await new Diarizer(f.factory).run(pcm(5));
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ start: 0, end: 2 });
    expect(turns[0]).not.toHaveProperty('id');
  });

  it('joins one utterance that crosses a window boundary into a single turn', async () => {
    const f = fake([[{ start: 29, end: 30, id: 1 }], [{ start: 0, end: 1, id: 1 }]]);
    const turns = await new Diarizer(f.factory).run(pcm(40));
    expect(turns.map((t) => [t.start, t.end])).toEqual([[29, 31]]);
  });

  it('keeps two short halves across a boundary that together reach 0.6 s', async () => {
    const f = fake([[{ start: 29.75, end: 30, id: 1 }], [{ start: 0, end: 0.5, id: 1 }]]);
    const turns = await new Diarizer(f.factory).run(pcm(40));
    expect(turns.map((t) => [t.start, t.end])).toEqual([[29.75, 30.5]]);
  });

  it('does not join across a boundary when the speaker class differs or the gap is wide', async () => {
    const f = fake([
      [{ start: 28, end: 30, id: 1 }],
      [
        { start: 0, end: 1.5, id: 2 },
        { start: 2, end: 4, id: 1 },
      ],
    ]);
    const turns = await new Diarizer(f.factory).run(pcm(40));
    expect(turns.map((t) => [t.start, t.end])).toEqual([
      [28, 30],
      [30, 31.5],
      [32, 34],
    ]);
  });

  it('drops stretches shorter than 0.6 s and returns [] without embedding when none are left', async () => {
    const f = fake([
      [
        { start: 0, end: 0.59, id: 1 },
        { start: 5, end: 5.5, id: 2 },
      ],
    ]);
    expect(await new Diarizer(f.factory).run(pcm(10))).toEqual([]);
    expect(f.models.embed).not.toHaveBeenCalled();
  });

  it('keeps a stretch of exactly 0.6 s', async () => {
    const f = fake([[{ start: 1, end: 1.6, id: 1 }]]);
    expect(await new Diarizer(f.factory).run(pcm(5))).toHaveLength(1);
  });

  it('embeds at most 12 s per stretch and never past the end of the audio', async () => {
    const f = fake([[{ start: 2, end: 20, id: 1 }], [{ start: 3, end: 9, id: 1 }]]);
    await new Diarizer(f.factory).run(pcm(35));
    expect(f.embedded.map((s) => s.length)).toEqual([12 * RATE, 2 * RATE]); // 33..35 clipped at the audio end
  });

  it('normalises embeddings and returns them on the turns with cluster labels', async () => {
    const f = fake(
      [
        [
          { start: 0, end: 2, id: 1 },
          { start: 3, end: 5, id: 2 },
        ],
      ],
      (_s, i) => (i === 0 ? Float32Array.from([3, 4]) : Float32Array.from([0, -2])),
    );
    const turns = await new Diarizer(f.factory).run(pcm(6));
    expect(Array.from(turns[0].embedding)).toEqual([expect.closeTo(0.6), expect.closeTo(0.8)]);
    expect(Array.from(turns[1].embedding)).toEqual([0, -1]);
    expect(turns[0].speaker).not.toBe(turns[1].speaker);
  });

  it('clusters to the requested speaker count', async () => {
    const f = fake(
      [
        [
          { start: 0, end: 2, id: 1 },
          { start: 3, end: 5, id: 2 },
          { start: 6, end: 8, id: 1 },
        ],
      ],
      (_s, i) => [Float32Array.from([1, 0]), Float32Array.from([0, 1]), Float32Array.from([0.9, 0.1])][i],
    );
    const auto = await new Diarizer(f.factory).run(pcm(9), {});
    expect(new Set(auto.map((t) => t.speaker)).size).toBe(2);
    const f1 = fake(
      [
        [
          { start: 0, end: 2, id: 1 },
          { start: 3, end: 5, id: 2 },
        ],
      ],
      (_s, i) => [Float32Array.from([1, 0]), Float32Array.from([0, 1])][i],
    );
    const one = await new Diarizer(f1.factory).run(pcm(9), { speakers: 1 });
    expect(new Set(one.map((t) => t.speaker)).size).toBe(1);
    expect(DEFAULT_THRESHOLD).toBe(0.2);
  });

  it('a threshold of 2 (any distance) groups every voice into one speaker', async () => {
    const f = fake(
      [
        [
          { start: 0, end: 2, id: 1 },
          { start: 3, end: 5, id: 2 },
        ],
      ],
      (_s, i) => [Float32Array.from([1, 0]), Float32Array.from([0, 1])][i],
    );
    const turns = await new Diarizer(f.factory).run(pcm(6), { threshold: 2 });
    expect(new Set(turns.map((t) => t.speaker)).size).toBe(1);
  });

  it('maps progress: download, speech finding to 0.5, voices to 0.95, grouping 0.97, done 1', async () => {
    const f = fake([[{ start: 0, end: 2, id: 1 }], [{ start: 0, end: 2, id: 1 }]]);
    const seen: Progress[] = [];
    await new Diarizer(f.factory).run(pcm(40), { onProgress: (p) => seen.push(p) });
    expect(seen.map((p) => [p.phase, p.fraction, p.message])).toEqual([
      ['download', 0, 'Loading speaker models (≈ 100 MB, cached after first use)…'],
      ['transcribe', 0, 'Finding speech 1 of 2…'],
      ['transcribe', 0.25, 'Finding speech 2 of 2…'],
      ['transcribe', 0.5, 'Identifying voices 1 of 2…'],
      ['transcribe', 0.725, 'Identifying voices 2 of 2…'],
      ['transcribe', 0.97, 'Grouping speakers…'],
      ['transcribe', 1, 'Done'],
    ]);
  });

  it('averages per-file download fractions; a null fraction reports the running average', async () => {
    const models = fake([]).models;
    const seen: Progress[] = [];
    const d = new Diarizer(async ({ onFile }) => {
      onFile('seg.onnx', null);
      onFile('seg.onnx', 0.5);
      onFile('emb.onnx', 1);
      onFile('emb.onnx', null);
      return models;
    });
    await d.run(pcm(1), { onProgress: (p) => seen.push(p) });
    expect(seen.slice(1, 5).map((p) => [p.fraction, p.message])).toEqual([
      [null, 'Downloading speaker models… '],
      [0.5, 'Downloading speaker models… 50%'],
      [0.75, 'Downloading speaker models… 75%'],
      [0.75, 'Downloading speaker models… 75%'],
    ]);
  });

  it('stops with an aborted EngineError before segmenting', async () => {
    const f = fake([]);
    const ac = new AbortController();
    ac.abort();
    await expect(new Diarizer(f.factory).run(pcm(5), { signal: ac.signal })).rejects.toMatchObject({
      kind: 'aborted',
    });
    expect(f.models.speechSpans).not.toHaveBeenCalled();
  });

  it('stops with an aborted EngineError between voices', async () => {
    const ac = new AbortController();
    const f = fake(
      [
        [
          { start: 0, end: 2, id: 1 },
          { start: 3, end: 5, id: 2 },
        ],
      ],
      () => {
        ac.abort();
        return Float32Array.from([1, 0]);
      },
    );
    await expect(new Diarizer(f.factory).run(pcm(6), { signal: ac.signal })).rejects.toMatchObject({
      kind: 'aborted',
    });
    expect(f.models.embed).toHaveBeenCalledTimes(1);
  });

  it('loads the models once across runs until disposed', async () => {
    const f = fake([]);
    const d = new Diarizer(f.factory);
    await d.run(pcm(1));
    await d.run(pcm(1));
    expect(f.factory).toHaveBeenCalledTimes(1);
    await d.dispose();
    await d.run(pcm(1));
    expect(f.factory).toHaveBeenCalledTimes(2);
  });

  it('a load failure is an engine EngineError, and the next run tries again', async () => {
    const models = fake([]).models;
    const factory = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(models);
    const d = new Diarizer(factory);
    await expect(d.run(pcm(1))).rejects.toMatchObject({
      kind: 'engine',
      message: 'Could not load the speaker models: offline',
    });
    await expect(d.run(pcm(1))).resolves.toEqual([]);
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('a non-Error load failure is stringified', async () => {
    await expect(new Diarizer(() => Promise.reject('nope')).run(pcm(1))).rejects.toThrow(
      'Could not load the speaker models: nope',
    );
  });

  it('uses the global test factory when none is given', async () => {
    const f = fake([]);
    (globalThis as { __VTT_DIARIZE_FACTORY__?: unknown }).__VTT_DIARIZE_FACTORY__ = f.factory;
    await new Diarizer().run(pcm(1));
    expect(f.factory).toHaveBeenCalledTimes(1);
  });

  it('dispose is safe before any load, without a dispose hook, and when freeing throws', async () => {
    await expect(new Diarizer().dispose()).resolves.toBeUndefined();
    const bare = new Diarizer(async () => ({ speechSpans: async () => [], embed: async () => new Float32Array(2) }));
    await bare.run(pcm(1));
    await expect(bare.dispose()).resolves.toBeUndefined();
    const f = fake([]);
    vi.mocked(f.models.dispose!).mockRejectedValue(new Error('gone'));
    const d = new Diarizer(f.factory);
    await d.run(pcm(1));
    await expect(d.dispose()).resolves.toBeUndefined();
  });

  it('dispose after a failed load is safe', async () => {
    const d = new Diarizer(() => Promise.reject(new Error('x')));
    await expect(d.run(pcm(1))).rejects.toThrow();
    await expect(d.dispose()).resolves.toBeUndefined();
  });
});
