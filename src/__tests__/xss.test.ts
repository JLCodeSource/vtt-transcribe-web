// Characterisation: pins that user-controlled text (transcript, speaker names, file names) is rendered as
// text, never as HTML. Passes on arrival: no production change.
import { mount, unmount } from 'svelte';
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import TranscriptViewer from '../components/TranscriptViewer.svelte';
import Jobs from '../components/Jobs.svelte';
import { toJson, toSrt, toTxt, toVtt } from '../lib/format';
import type { StoredJob } from '../lib/store';

const EVIL = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';

const job = (): StoredJob => ({
  id: 'j1',
  name: `${EVIL}.wav`,
  completedAt: 1,
  schema: 2,
  sourceLang: 'en',
  engine: 'local',
  segments: [{ start: 0, end: 1, text: EVIL }],
  translations: { es: { lang: 'es', texts: [EVIL], createdAt: 1 } },
  diarizations: [
    {
      id: 'v1',
      name: EVIL,
      createdAt: 1,
      origin: 'auto',
      names: { 0: EVIL },
      turns: [{ start: 0, end: 1, embedding: Float32Array.from([1]), speaker: 0 }],
    },
  ],
  activeDiarization: 'v1',
  awaitingReview: false,
  translate: null,
  ranOn: 'on this device',
  retention: { mode: 'days', days: 7 },
  expiresAt: 99,
  downloadedAt: null,
  hasAudio: false,
});

let app: object | undefined;
afterEach(() => {
  if (app) void unmount(app);
  app = undefined;
  document.body.innerHTML = '';
});

const noop = () => {};
function expectInert() {
  expect(document.querySelector('img[src="x"]')).toBeNull();
  expect(document.querySelector('script')).toBeNull();
  expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
}

describe('hostile text is rendered escaped', () => {
  it('in the transcript viewer: segment text, translation, speaker names and version names', () => {
    for (const lang of [null, 'es']) {
      app = mount(TranscriptViewer, {
        target: document.body,
        props: {
          job: job(),
          lang,
          basename: 'x',
          onreset: noop,
          onaddlanguage: async () => 'queued' as const,
          onrecluster: noop,
          onsetversion: noop,
          onrenameversion: noop,
          ondeleteversion: noop,
        },
      });
      expectInert();
      expect(document.body.textContent).toContain('<img src=x');
      void unmount(app);
      document.body.innerHTML = '';
      app = undefined;
    }
  });

  it('in the job list: file names', () => {
    app = mount(Jobs, {
      target: document.body,
      props: {
        live: [],
        position: () => 0,
        jobs: [job()],
        unsaved: () => false,
        storageError: EVIL,
        onnew: noop,
        oncancel: noop,
        ondismiss: noop,
        onretry: noop,
        canRetry: () => false,
        onopen: noop,
        ondelete: noop,
        onretention: noop,
        onclearerror: noop,
      },
    });
    expectInert();
    expect(document.body.textContent).toContain('<img src=x');
  });

  it('exports carry the text as data, never executing anything', () => {
    const segs = job().segments;
    for (const fn of [toSrt, toVtt, toTxt, toJson]) expect(fn(segs)).toContain('onerror');
  });
});

describe('no component can inject raw HTML', () => {
  const dir = 'src';
  const files = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (e.name === '__tests__' ? [] : files(`${d}/${e.name}`)) : [`${d}/${e.name}`],
    );
  it('uses no {@html}, innerHTML, outerHTML, insertAdjacentHTML, document.write or eval', () => {
    for (const f of files(dir).filter((f) => /\.(svelte|ts)$/.test(f))) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(
        /\{@html|\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(/,
      );
    }
  });
});
