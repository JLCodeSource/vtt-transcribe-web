import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { JobService, type ServiceDeps } from '../lib/service';
import { JobStore } from '../lib/store';
import { DAY_MS } from '../lib/retention';
import type { JobOptions, Outcome } from '../lib/pipeline';

const opts: JobOptions = {
  engine: 'local',
  apiKey: 'sk-secret',
  model: 'base',
  language: 'en',
  target: '',
  diarize: false,
  speakerCount: 'auto',
};
const file = (n: string) => new File(['x'], n);

function make(
  o: {
    idb?: IDBFactory | undefined;
    clock?: { t: number };
    runner?: (kind: string) => Outcome;
    keepAudio?: boolean;
  } = {},
) {
  const clock = o.clock ?? { t: Date.UTC(2026, 0, 1) };
  const idb = 'idb' in o ? o.idb : new IDBFactory();
  const ran: string[] = [];
  let count = 0;
  let waiters: { n: number; resolve: () => void }[] = [];
  const svc = new JobService({
    store: new JobStore(idb as IDBFactory),
    onSettled: () => {
      count++;
      for (const w of waiters) if (count >= w.n) w.resolve();
      waiters = waiters.filter((w) => count < w.n);
    },
    now: () => clock.t,
    defaultRetention: () => ({ mode: 'days', days: 7 }),
    keepAudio: () => !!o.keepAudio,
    run: async (item) => {
      ran.push(item.name);
      return (
        o.runner?.(item.input.kind) ?? {
          kind: 'process',
          segments: [{ start: 0, end: 1, text: item.name }],
          turns: null,
          ranOn: 'test',
          detectedLang: '',
        }
      );
    },
  });
  /** Resolves once n items in total have settled (saved and refreshed), however slow the machine is. */
  const settled = (n: number) =>
    count >= n ? Promise.resolve() : new Promise<void>((resolve) => waiters.push({ n, resolve }));
  return { svc, ran, clock, idb, settled };
}

describe('JobService', () => {
  it('runs several files in submit order and saves each result with a 7 day expiry', async () => {
    const { svc, ran, clock, settled } = make();
    svc.submit([file('a.wav'), file('b.wav'), file('c.wav')], opts);
    await settled(3);
    expect(ran).toEqual(['a.wav', 'b.wav', 'c.wav']);
    expect(svc.queue.items).toHaveLength(0); // saved results leave the live list
    expect(svc.stored.map((j) => j.name).sort()).toEqual(['a.wav', 'b.wav', 'c.wav']);
    expect(svc.stored[0].expiresAt).toBe(clock.t + 7 * DAY_MS);
  });

  it('results survive a reload (new service on the same database) and never contain the API key or audio', async () => {
    const a = make();
    a.svc.submit([file('a.wav')], opts);
    await a.settled(1);
    const b = make({ idb: a.idb });
    await b.svc.refresh();
    expect(b.svc.jobs).toHaveLength(1);
    expect(b.svc.jobs[0].segments[0].text).toBe('a.wav');
    expect(JSON.stringify(b.svc.jobs)).not.toContain('sk-secret');
    expect(b.svc.jobs[0].hasAudio).toBe(false);
    expect(await b.svc.audioFor(b.svc.jobs[0].id)).toBeUndefined();
  });

  it('keeps the audio only when the user opted in', async () => {
    const { svc, settled } = make({ keepAudio: true });
    svc.submit([file('a.wav')], opts);
    await settled(1);
    expect(svc.stored[0].hasAudio).toBe(true);
    svc.files.clear(); // simulate a reload
    expect(await svc.audioFor(svc.stored[0].id)).toBeDefined();
  });

  it('sweeps expired results using the injected clock, and honours a per-item override', async () => {
    const { svc, clock, settled } = make();
    svc.submit([file('a.wav'), file('b.wav')], opts);
    await settled(2);
    const [first, second] = [...svc.stored].sort((x, y) => x.name.localeCompare(y.name));
    await svc.setRetention(second.id, { mode: 'keep' });
    clock.t += 6 * DAY_MS;
    expect(await svc.sweep()).toEqual([]);
    clock.t += 2 * DAY_MS;
    expect(await svc.sweep()).toEqual([first.id]);
    expect(svc.stored.map((j) => j.name)).toEqual(['b.wav']);
  });

  it('delete after download removes the item after the grace period', async () => {
    const { svc, clock, settled } = make();
    svc.submit([file('a.wav')], opts);
    await settled(1);
    const id = svc.stored[0].id;
    await svc.setRetention(id, { mode: 'afterDownload' });
    clock.t += 365 * DAY_MS;
    expect(await svc.sweep()).toEqual([]); // not downloaded yet
    await svc.markDownloaded(id);
    expect(await svc.sweep()).toEqual([]); // grace period
    clock.t += 16 * 60_000;
    expect(await svc.sweep()).toEqual([id]);
  });

  it('with reviewFirst, defers translation until the speakers are reviewed, then queues it', async () => {
    const turns = [{ start: 0, end: 1, embedding: Float32Array.from([1, 0]), speaker: 0 }];
    const { svc, ran, settled } = make({
      runner: (k) =>
        k === 'process'
          ? { kind: 'process', segments: [{ start: 0, end: 1, text: 'hi' }], turns, ranOn: 'test', detectedLang: 'en' }
          : { kind: 'translate', segments: [{ start: 0, end: 1, text: 'hi', translation: 'hola' }] },
    });
    svc.submit([file('a.wav')], { ...opts, diarize: true, target: 'es', reviewFirst: true });
    await settled(1);
    const job = svc.stored[0];
    expect(job.awaitingReview).toBe(true);
    expect(ran).toEqual(['a.wav']);
    await svc.finishReview(job.id, turns, { 0: 'Ada' });
    await settled(2);
    expect(ran).toEqual(['a.wav', 'a.wav']);
    const done = svc.stored[0];
    expect(done.awaitingReview).toBe(false);
    expect(done.translate).toBeNull();
    expect(done.translations.es.texts).toEqual(['hola']);
    expect(done.segments[0]).toEqual({ start: 0, end: 1, text: 'hi' }); // the original is never edited
    expect(done.diarizations[0].names).toEqual({ 0: 'Ada' });
  });

  it('by default nothing is deferred: translation already happened, only the speaker review is left', async () => {
    const turns = [{ start: 0, end: 1, embedding: Float32Array.from([1, 0]), speaker: 0 }];
    const { svc, ran, settled } = make({
      runner: () => ({
        kind: 'process',
        segments: [{ start: 0, end: 1, text: 'hi', translation: 'hola' }],
        turns,
        ranOn: 'test',
        detectedLang: 'en',
      }),
    });
    svc.submit([file('a.wav')], { ...opts, diarize: true, target: 'es' });
    await settled(1);
    expect(svc.stored[0].awaitingReview).toBe(true);
    expect(svc.stored[0].translate).toBeNull();
    await svc.finishReview(svc.stored[0].id, turns, { 0: 'Ada' });
    expect(svc.queue.items).toEqual([]); // nothing was queued by the review, so there is nothing to wait for
    expect(ran).toEqual(['a.wav']); // no second (translate) task
    expect(svc.stored[0].translations.es.texts).toEqual(['hola']);
    expect(svc.stored[0].segments[0].translation).toBeUndefined();
  });

  it('a storage failure keeps the result in memory with a message instead of losing it', async () => {
    const { svc, settled } = make({ idb: null as unknown as IDBFactory });
    svc.submit([file('a.wav')], opts);
    await settled(1);
    expect(svc.stored).toHaveLength(0);
    expect(svc.jobs).toHaveLength(1);
    expect(svc.isUnsaved(svc.jobs[0].id)).toBe(true);
    expect(svc.storageError).toMatch(/only until you close this tab/);
  });

  it('deleteAll empties the store and the queue', async () => {
    const { svc, settled } = make();
    svc.submit([file('a.wav')], opts);
    await settled(1);
    await svc.deleteAll();
    expect(svc.jobs).toEqual([]);
    expect(svc.storageError).toBe('');
  });
});

describe('JobService characterisation', () => {
  type Run = ServiceDeps['run'];
  const process = (segments: Extract<Outcome, { kind: 'process' }>['segments'], extra = {}) =>
    ({ kind: 'process', segments, turns: null, ranOn: 'test', detectedLang: '', ...extra }) as Outcome;
  const turns = [
    { start: 0, end: 1, embedding: Float32Array.from([1, 0]), speaker: 0 },
    { start: 1, end: 2, embedding: Float32Array.from([0, 1]), speaker: 1 },
  ];

  function build(run: Run, o: { keepAudio?: boolean } = {}) {
    const clock = { t: Date.UTC(2026, 0, 1) };
    const store = new JobStore(new IDBFactory());
    const settled: string[] = [];
    let n = 0;
    const svc = new JobService({
      store,
      run,
      now: () => clock.t,
      defaultRetention: () => ({ mode: 'days', days: 7 }),
      keepAudio: () => !!o.keepAudio,
      onSettled: (i) => settled.push(`${i.name}:${i.status}`),
      newId: () => `job${++n}`,
    });
    return { svc, store, clock, settled };
  }
  /** Wait until nothing is waiting, running or being saved. */
  const idle = (svc: JobService) =>
    vi.waitFor(
      () => expect(svc.queue.items.filter((i) => i.status !== 'failed' && i.status !== 'cancelled')).toEqual([]),
      {
        timeout: 5000,
      },
    );
  const ok =
    (text = 'hi', extra = {}): Run =>
    async () =>
      process([{ start: 0, end: 1, text }], extra);

  it('notifies listeners on queue changes and refresh until unsubscribed', async () => {
    const { svc } = build(ok());
    const fn = vi.fn();
    const off = svc.onChange(fn);
    await svc.refresh();
    expect(fn).toHaveBeenCalledTimes(1);
    off();
    await svc.refresh();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('migrate: success is silent, a failure becomes the storage error', async () => {
    const { svc, store } = build(ok());
    await svc.migrate();
    expect(svc.storageError).toBe('');
    vi.spyOn(store, 'migrateAll').mockRejectedValue(new Error('blocked'));
    await svc.migrate();
    expect(svc.storageError).toBe('blocked');
  });

  it('a failing list is reported, unless unsaved results already explain the problem', async () => {
    const { svc, store } = build(ok());
    vi.spyOn(store, 'list').mockRejectedValue(new Error('list failed'));
    await svc.refresh();
    expect(svc.storageError).toBe('list failed');
    svc.dismissStorageError();
    vi.spyOn(store, 'put').mockRejectedValue(new Error('quota'));
    svc.submit([file('a.wav')], opts);
    await idle(svc);
    expect(svc.storageError).toMatch(/^quota This result is kept only/);
  });

  it('lists unsaved and stored results newest first, the stored copy winning on the same id', async () => {
    const { svc, store, clock } = build(ok());
    svc.submit([file('a.wav')], opts);
    await idle(svc);
    const put = vi.spyOn(store, 'put').mockRejectedValueOnce(new Error('quota'));
    clock.t += 1000;
    svc.submit([file('b.wav')], opts);
    await idle(svc);
    expect(svc.jobs.map((j) => [j.name, svc.isUnsaved(j.id)])).toEqual([
      ['b.wav', true],
      ['a.wav', false],
    ]);
    put.mockRestore();
    await svc.markDownloaded('job2'); // saving it again succeeds and moves it to the store
    expect(svc.isUnsaved('job2')).toBe(false);
    expect(svc.jobs.map((j) => j.name)).toEqual(['b.wav', 'a.wav']);
  });

  it('getJob reports a read failure and returns undefined', async () => {
    const { svc, store } = build(ok());
    vi.spyOn(store, 'get').mockRejectedValue(new Error('read failed'));
    expect(await svc.getJob('x')).toBeUndefined();
    expect(svc.storageError).toBe('read failed');
  });

  it('keeps the transcript when the audio cannot be stored', async () => {
    const { svc, store } = build(ok(), { keepAudio: true });
    vi.spyOn(store, 'putAudio').mockRejectedValue(new Error('too big'));
    svc.submit([file('a.wav')], opts);
    await idle(svc);
    expect(svc.stored[0].hasAudio).toBe(false);
    expect(svc.storageError).toBe('Saved the transcript, but not the audio: too big');
  });

  it('does not try to store audio when the transcript itself could not be saved', async () => {
    const { svc, store } = build(ok(), { keepAudio: true });
    vi.spyOn(store, 'put').mockRejectedValue(new Error('quota'));
    const putAudio = vi.spyOn(store, 'putAudio');
    svc.submit([file('a.wav')], opts);
    await idle(svc);
    expect(putAudio).not.toHaveBeenCalled();
  });

  it('records the detected language for auto, empty when nothing was detected, and strips per-segment extras', async () => {
    const { svc } = build(async (item) =>
      process([{ start: 0, end: 1, text: 'hola', speaker: 'A', translation: 'hi' }], {
        detectedLang: item.name === 'a.wav' ? 'es' : '',
      }),
    );
    svc.submit([file('a.wav'), file('b.wav')], { ...opts, language: 'auto' });
    await idle(svc);
    const byName = Object.fromEntries(svc.stored.map((j) => [j.name, j]));
    expect(byName['a.wav'].sourceLang).toBe('es');
    expect(byName['b.wav'].sourceLang).toBe('');
    expect(byName['a.wav'].segments).toEqual([{ start: 0, end: 1, text: 'hola' }]);
    expect(byName['a.wav'].translations).toEqual({}); // translated segments without a target are not kept
  });

  it('stores a translation only when there is a target, falling back to the original for untranslated lines', async () => {
    const { svc } = build(async () =>
      process([
        { start: 0, end: 1, text: 'a', translation: 'A' },
        { start: 1, end: 2, text: 'b' },
      ]),
    );
    svc.submit([file('a.wav')], { ...opts, target: 'fr' });
    await idle(svc);
    expect(svc.stored[0].translations.fr.texts).toEqual(['A', 'b']);
  });

  it('a failed run is reported to onSettled and stays in the queue, with nothing stored', async () => {
    const { svc, settled } = build(async () => {
      throw new Error('boom');
    });
    svc.submit([file('a.wav')], opts);
    await vi.waitFor(() => expect(settled).toEqual(['a.wav:failed']));
    expect(svc.queue.items.map((i) => i.status)).toEqual(['failed']);
    expect(svc.stored).toEqual([]);
  });

  it('a translation finishing after its result was deleted saves nothing', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { svc } = build(async (item) => {
      if (item.input.kind === 'translate') {
        await gate;
        return { kind: 'translate', segments: [{ start: 0, end: 1, text: 'hi', translation: 'salut' }] };
      }
      return process([{ start: 0, end: 1, text: 'hi' }]);
    });
    svc.submit([file('a.wav')], opts);
    await idle(svc);
    expect(await svc.addLanguage('job1', 'fr', 'openai', 'k')).toBe('queued');
    await svc.delete('job1');
    release();
    await idle(svc);
    expect(await svc.getJob('job1')).toBeUndefined();
  });

  describe('speaker review', () => {
    const diarized: Run = async (item) =>
      item.input.kind === 'translate'
        ? { kind: 'translate', segments: [{ start: 0, end: 1, text: 'hi', translation: 'hallo' }] }
        : { ...process([{ start: 0, end: 1, text: 'hi' }], { detectedLang: 'en' }), turns };

    it('skipping the review hides speaker labels but keeps the versions', async () => {
      const { svc } = build(diarized);
      svc.submit([file('a.wav')], { ...opts, diarize: true });
      await idle(svc);
      await svc.finishReview('job1', null, {});
      const j = svc.stored[0];
      expect(j.awaitingReview).toBe(false);
      expect(j.activeDiarization).toBeNull();
      expect(j.diarizations).toHaveLength(1);
    });

    it('a review for a missing result does nothing', async () => {
      const { svc, store } = build(diarized);
      const put = vi.spyOn(store, 'put');
      await svc.finishReview('nope', null, {});
      expect(put).not.toHaveBeenCalled();
    });

    it('after a reload the deferred translation is rebuilt from the stored request and the given key', async () => {
      const a = build(diarized);
      a.svc.submit([file('a.wav')], { ...opts, language: 'auto', diarize: true, target: 'de', reviewFirst: true });
      await idle(a.svc);
      expect(a.svc.stored[0].translate).toEqual({ engine: 'local', target: 'de', from: 'en' });
      const seen: Array<{ kind: string; options: unknown; from?: string }> = [];
      const b = new JobService({
        store: a.store,
        run: async (item, ctx) => {
          seen.push(item.input as never);
          return diarized(item, ctx);
        },
        defaultRetention: () => ({ mode: 'keep' }),
        keepAudio: () => false,
      });
      await b.finishReview('job1', null, {}, 'sk-later');
      await idle(b);
      expect(seen[0]).toMatchObject({
        kind: 'translate',
        from: 'en',
        options: { engine: 'local', apiKey: 'sk-later', model: 'base', language: 'en', target: 'de', diarize: false },
      });
      expect(b.stored[0].translations.de.texts).toEqual(['hallo']);
    });
  });

  describe('editing stored results', () => {
    async function withVersions() {
      const b = build(async () => ({ ...process([{ start: 0, end: 2, text: 'hi' }]), turns }));
      b.svc.submit([file('a.wav')], { ...opts, diarize: true });
      await idle(b.svc);
      return b;
    }

    it('edit saves what the function returns and reports whether anything changed', async () => {
      const { svc } = await withVersions();
      expect(await svc.edit('job1', () => null)).toBe(false);
      expect(await svc.edit('missing', (j) => j)).toBe(false);
      expect(await svc.edit('job1', (j) => ({ ...j, name: 'renamed' }))).toBe(true);
      expect(svc.stored[0].name).toBe('renamed');
    });

    it('version wrappers: recluster adds, rename, set active and delete apply to the stored result', async () => {
      const { svc } = await withVersions();
      expect(await svc.recluster('job1', 1)).toBe(true);
      expect(svc.stored[0].diarizations.map((v) => v.name)).toEqual([
        'Speakers (version 1)',
        '1 speaker (re-clustered)',
      ]);
      const [v1, v2] = svc.stored[0].diarizations.map((v) => v.id);
      expect(svc.stored[0].activeDiarization).toBe(v2);
      await svc.renameVersion('job1', v1, ' Mine ');
      await svc.setActiveVersion('job1', v1);
      expect(svc.stored[0].diarizations[0].name).toBe('Mine');
      expect(svc.stored[0].activeDiarization).toBe(v1);
      await svc.updateReview('job1', turns.slice(0, 1), { 0: 'Ada' });
      expect(svc.stored[0].diarizations[0].names).toEqual({ 0: 'Ada' });
      expect(svc.stored[0].diarizations[0].turns).toHaveLength(1);
      await svc.deleteVersion('job1', v1);
      expect(svc.stored[0].diarizations.map((v) => v.id)).toEqual([v2]);
      expect(svc.stored[0].activeDiarization).toBe(v2);
    });

    it('setRetention and markDownloaded ignore missing results; the first download time is kept', async () => {
      const { svc, store, clock } = await withVersions();
      const put = vi.spyOn(store, 'put');
      await svc.setRetention('missing', { mode: 'keep' });
      await svc.markDownloaded('missing');
      expect(put).not.toHaveBeenCalled();
      const first = clock.t;
      await svc.markDownloaded('job1');
      clock.t += 1000;
      await svc.markDownloaded('job1');
      expect(svc.stored[0].downloadedAt).toBe(first);
    });
  });

  describe('addLanguage', () => {
    async function stored(lang: string) {
      const queued: Array<{ id: string; input: unknown }> = [];
      const b = build(async (item) => {
        queued.push({ id: item.id, input: item.input });
        return item.input.kind === 'translate'
          ? { kind: 'translate', segments: [{ start: 0, end: 1, text: 'hi', translation: 'ciao' }] }
          : process([{ start: 0, end: 1, text: 'hi' }]);
      });
      b.svc.submit([file('a.wav')], { ...opts, language: lang });
      await idle(b.svc);
      queued.length = 0;
      return { ...b, queued };
    }

    it('is missing for an unknown result', async () => {
      const { svc } = await stored('en');
      expect(await svc.addLanguage('nope', 'it', 'local', '')).toBe('missing');
    });

    it('on-device without a known source asks for one and queues nothing', async () => {
      const { svc, queued } = await stored('auto');
      expect(await svc.addLanguage('job1', 'it', 'local', '')).toBe('needs-source');
      await idle(svc);
      expect(queued).toEqual([]);
    });

    it('a supplied source is stored on the result once, then used', async () => {
      const { svc, queued, clock } = await stored('auto');
      expect(await svc.addLanguage('job1', 'it', 'local', '', 'en')).toBe('queued');
      await idle(svc);
      expect(svc.stored[0].sourceLang).toBe('en');
      expect(svc.stored[0].translations.it.texts).toEqual(['ciao']);
      expect(queued[0].id).toBe(`job1:t:it:${clock.t}`);
      expect(queued[0].input).toMatchObject({
        kind: 'translate',
        from: 'en',
        options: { language: 'en', target: 'it' },
      });
    });

    it('OpenAI translates without a known source, sending auto', async () => {
      const { svc, queued } = await stored('auto');
      expect(await svc.addLanguage('job1', 'it', 'openai', 'sk')).toBe('queued');
      await idle(svc);
      expect(queued[0].input).toMatchObject({ from: 'auto', options: { engine: 'openai', apiKey: 'sk' } });
    });
  });

  describe('audio and deletion', () => {
    it('audioFor returns undefined when the stored copy cannot be read', async () => {
      const { svc, store } = build(ok());
      vi.spyOn(store, 'getAudio').mockRejectedValue(new Error('gone'));
      expect(await svc.audioFor('x')).toBeUndefined();
    });

    it('delete forgets the result, its file and options, even when the store fails', async () => {
      const { svc, store } = build(ok());
      svc.submit([file('a.wav')], opts);
      await idle(svc);
      vi.spyOn(store, 'remove').mockRejectedValueOnce(new Error('locked'));
      await svc.delete('job1');
      expect(svc.storageError).toBe('locked');
      expect(svc.files.has('job1')).toBe(false);
      await svc.delete('job1');
      expect(svc.jobs).toEqual([]);
    });

    it('delete removes an unsaved result from memory', async () => {
      const { svc, store } = build(ok());
      vi.spyOn(store, 'put').mockRejectedValue(new Error('quota'));
      svc.submit([file('a.wav')], opts);
      await idle(svc);
      expect(svc.jobs).toHaveLength(1);
      await svc.delete('job1');
      expect(svc.jobs).toEqual([]);
    });

    it('dismissStorageError clears the message and notifies', async () => {
      const { svc } = build(ok());
      svc.storageError = 'x';
      const fn = vi.fn();
      svc.onChange(fn);
      svc.dismissStorageError();
      expect(svc.storageError).toBe('');
      expect(fn).toHaveBeenCalled();
    });

    it('deleteAll aborts and removes the running item and drops the waiting ones; nothing is left listed or stored', async () => {
      const signals: AbortSignal[] = [];
      const { svc, store, settled } = build(
        (_item, ctx) =>
          new Promise((_, reject) => {
            signals.push(ctx.signal);
            ctx.signal.addEventListener('abort', () => reject(new Error('Cancelled.')));
          }),
      );
      svc.submit([file('a.wav'), file('b.wav')], opts);
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      await svc.deleteAll();
      expect(signals[0].aborted).toBe(true);
      expect(svc.files.size).toBe(0);
      expect(svc.queue.items).toEqual([]); // the running job too, straight away
      await new Promise((r) => setTimeout(r)); // one macrotask: the aborted run's microtask chain has finished
      expect(svc.queue.items).toEqual([]);
      expect(await store.list()).toEqual([]);
      expect(svc.jobs).toEqual([]);
      expect(settled).toEqual([]);
      expect(signals).toHaveLength(1); // b.wav never ran
    });
  });
});
