# VTT Transcribe Web

**Live site: https://jlcodesource.github.io/vtt-transcribe-web/**

Turn audio and video into text, entirely in your browser. There is no backend, no account and nothing to install.

- **Private by default.** Speech recognition (Whisper) runs on your own device. Your files are not uploaded anywhere. If you prefer, you can opt in to OpenAI with your own API key.
- **Several files at once.** Add as many as you like; they run one at a time and the results are kept in your browser for a few days.
- **Optional extras.** Translation, and "who spoke when" speaker labels you can review, rename, merge and split.
- **Export** as SRT, VTT, TXT or JSON. Light, dark and auto theme; works on phones.

## Status

**Maintenance mode.** Security fixes only; no new features are planned. Issues and pull requests are welcome but may be answered slowly.

- Latest release: none tagged; the live site is built from `main` and deployed by GitHub Pages.
- Runs at https://jlcodesource.github.io/vtt-transcribe-web/.

How the three vtt repos build, publish and deploy, with diagrams: [ARCHITECTURE.md](https://github.com/JLCodeSource/vtt-transcribe-server/blob/main/docs/ARCHITECTURE.md) in vtt-transcribe-server.

## How to use it

1. Open the live site and drop in one or more audio or video files (mp3, wav, m4a, ogg, webm, mp4, mov).
2. Pick how to transcribe: **On this device** (default, no key, the first run downloads a model) or **OpenAI** (faster and more accurate, needs your key, uploads the audio to OpenAI).
3. Optionally pick the spoken language, a translation language and "Identify the speakers", then press **Transcribe**.
4. Watch progress in **Jobs**. When a result is ready, open it to read, search, review speakers and download it.
5. **Settings** controls how long results are kept, the remembered key, notifications, and "Delete all my data".

### The two engines

| Engine                          | How it works                                                                                                                                          | Key                 | Where your audio goes                                                                              |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------- |
| **On this device** (default)    | [transformers.js](https://github.com/huggingface/transformers.js) runs Whisper (tiny, base or small) with WebGPU if available, otherwise WebAssembly. | None                | Nowhere. Only the model files are downloaded from Hugging Face, once, then cached by your browser. |
| **OpenAI (bring your own key)** | The browser sends the audio straight to `api.openai.com` (`whisper-1`). Files over 24 MB are split into 10-minute chunks (OpenAI's limit is 25 MB).   | Your own OpenAI key | Your browser to OpenAI only.                                                                       |

## Translation and speakers

- **Translate**: pick a target language. OpenAI mode uses a chat model (`gpt-4o-mini`) in numbered batches; on-device mode uses small Opus-MT models (about 75 MB per direction, downloaded on first use) and is rougher. Models exist for English to and from Spanish, French, German, Italian, Dutch, Chinese, Arabic, Hindi and Russian, and for Japanese to English; any other pair between those languages goes through English (two models), and a target with no model is not offered on device. In OpenAI mode the transcript text (not the audio) is sent to OpenAI for translation. Exports and the viewer can show the original or the translation.
- **Speakers**: tick "Identify the speakers". Detection always runs on your device (pyannote-segmentation-3.0 + a WavLM x-vector, about 100 MB, cached). You then review each speaker (by default after transcription, detection and translation have all finished, so a batch runs to the end before it needs you; Settings → "Review the speakers before translating" asks first instead): play samples, rename, **merge** voices that are one person, or **split** one that is two. Names are written into the transcript and exports (`Ada: text`).
- **Accuracy**: on 3-minute two/three-speaker test conversations the automatic count was correct on 2 of 4, otherwise too high (over-splitting is deliberate: merging is one click), with 79-100% of speaking time attributed correctly. Choosing the speaker count up front uses it exactly. Overlapping speech is not separated.
- Opt-in real-model check: `REAL_DIARIZE=/path/to/audio.wav` (with a matching `.rttm`) `npx playwright test real-diarize --project=desktop`.

## Privacy claims and how to verify them

- The OpenAI key is held in memory. It is written to `localStorage` **only** if you turn on "Remember my OpenAI key on this device" in Settings (unencrypted; anyone using that browser profile can read it). Turning it off removes it.
- Finished results are saved **only in this browser** (IndexedDB, database `vtt-transcribe`), so they survive a reload. Every version is kept, never just the last rendering: the **original-language segments** (never edited, whether or not you translate), a **translation per language** you have added, and every **speaker labelling** (turns, voice embeddings and names). Adding a language or re-running with another number of speakers _adds_ a version (re-clustering reuses the stored embeddings, no model run); merge/split/rename edit only the active speaker version; you can switch, rename or delete a version (never the last one), and re-translating a language replaces only that language, after asking. Exports choose the language, the speaker version, and optionally a bilingual original + translation layout. Results saved by an earlier version of the app are upgraded automatically on load (a stored translation becomes one entry, shown as "Translation (language not recorded)"; stored speakers become version 1). The API key and the audio are not part of a saved result. The audio is kept only if you tick "Also keep the audio file" in Settings (off by default; it is needed only to play speaker samples when reviewing later) and is deleted together with its result. Nothing is uploaded to us: there is no server.
- Results are kept for the retention you choose: keep until deleted, delete after download, or hold N days (default: **7 days**), set as a default in Settings and per result in Jobs. Retention covers every version of a result together (one expiry per result). Expired results are deleted when the page loads and every minute while it is open. "Delete all my data" in Settings removes every result, any kept audio, settings, the saved key and the cached on-device models.
- Preferences (default retention, notification opt-in, keep-audio, theme) are small `localStorage` entries starting with `vtt.`.
- Notifications are optional browser notifications, requested only when you turn them on; the page must stay open. Nothing is sent anywhere.
- The key is sent only in the `Authorization` header to `api.openai.com`.
- On-device mode makes no request carrying your audio; the only external hosts are Hugging Face for model weights.
- The ONNX Runtime WebAssembly is served from this origin (`/ort/`), not a CDN.

Security notes:

- **CSP.** GitHub Pages cannot set headers, so `index.html` carries the policy as a `<meta>` tag: scripts only from this origin (plus `'wasm-unsafe-eval'` for WebAssembly, no `unsafe-eval`), `connect-src` limited to this origin, `api.openai.com` and Hugging Face, and `object-src 'none'`, `base-uri 'self'`, `form-action 'none'`. The edge container (`nginx.conf`) sends the same policy as a header on every response, plus `frame-ancestors 'none'` (meta tags cannot set it). `src/__tests__/csp.test.ts` keeps the two in step; `e2e/csp.spec.ts`, `e2e/real-csp.spec.ts` (real Whisper) and `e2e/container.spec.ts` prove the app runs with zero violations.
- **Key.** Memory only unless "Remember" is on; sent only as an `Authorization` header to `api.openai.com`; never logged, never in results or exports. The key is stored unencrypted in `localStorage` when remembered, so a script running on this origin could read it: the CSP, no raw-HTML rendering and a dependency-light bundle are the defence.
- **XSS.** Transcript text, translations, speaker names, version names and file names are rendered as text (no `{@html}`/`innerHTML`; `xss.test.ts` checks hostile payloads and the sources).
- **Model sources.** Models come from fixed Hugging Face ids at pinned commit revisions (`src/lib/models.ts`); Opus-MT ids are built only from a validated `xx-yy` pair. To upgrade a model, change its revision there and run the real-model e2e.

Verify: open DevTools → Network while transcribing (only your origin, `api.openai.com`, and in on-device mode `huggingface.co`/`*.hf.co`). `index.html` also ships a strict Content-Security-Policy `connect-src` allow-list, so the browser itself blocks any other destination; it also blocks transformers.js from fetching its ONNX Runtime code from a CDN, which is why that runtime is self-hosted. The e2e tests assert the host set.

## Queue, Jobs and what is not included

Pick several files and they run **one at a time, first in first out** (the models are heavy in a browser tab; nothing runs concurrently). The Jobs view shows each item's step (download model, transcribe, identify speakers, translate), the percent through the audio where the engine reports one, the queue position of waiting items, and Cancel for waiting or running items. Finished results appear under "Saved in this browser" where you can re-open, review speakers, download or delete them. The tab title shows progress, and an optional notification tells you when a job finishes or fails while the tab is in the background.

Queued items hold their files in memory, so **closing the tab drops anything still waiting or running**; only finished results persist. If the browser refuses to store a result (quota, private mode) the Jobs view says so and keeps it in memory for this tab so you can download it.

Out of scope for a static app with no server: **email notifications, accounts and cross-device history.** Results exist only in the browser that made them, and clearing site data deletes them.

## Known limits

- Browser-side decoding uses `decodeAudioData`: whole file in memory, and only formats/codecs your browser supports (mp4/mov need a decodable audio track). A very long recording (hours) may exhaust memory. ffmpeg.wasm is not included (see below).
- Why no ffmpeg.wasm: the browser already decodes mp3, wav, m4a, ogg, webm and mp4 audio, so ffmpeg would only add rarer formats (mkv, avi, wma) at the cost of a ~30 MB download, a single-threaded (slow) build on GitHub Pages, which cannot send the headers multithreading needs, and licensing to check (the stock ffmpeg.wasm core is GPL-licensed, this project is BSD-3). It could be added later as an optional fallback that is downloaded only when a file fails to decode.
- On-device mode detects the language from the first 30 seconds (pick it yourself if the recording starts with silence or music); quality is below OpenAI; segments come from fixed 30 s windows, so a word on a boundary can be split.
- Long recordings and on-device memory: each processing stage frees its model before the next loads, but a very large file or the Small model on a low-memory device can still run out of memory. Use a smaller model or OpenAI mode.
- OpenAI returns no CORS header on 401 responses, so a wrong key looks like a network error to the browser; the UI says so.
- `whisper-1` is used because it is the OpenAI model that returns segment timestamps.

## For developers: build and test (no node needed on the host)

```bash
docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/w -w /w node:22-slim npm install
docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/w -w /w node:22-slim npx vitest run          # unit tests
docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/w -w /w node:22-slim npx svelte-check        # types
./scripts/check.sh                # the full strict gate in a container: npm ci, check, lint, format:check, test
./scripts/check.sh coverage       # ... plus the v8 coverage report (thresholds are in vite.config.ts)
# Inside the container the same gates are npm scripts: check, lint, format (write) / format:check, test, coverage.
./scripts/e2e.sh                  # full e2e suite in a container (builds Dockerfile.e2e once)
./scripts/e2e.sh --project=real   # any `playwright test` arguments (real = real Whisper tiny, speaker and translation models; subpath = the GitHub Pages shape)
# The suite runs on Chromium, Pixel-7 emulation, Firefox, WebKit and branded Chrome (AAC video), plus a 'real'
# project (real tiny Whisper and real speaker models, downloaded from Hugging Face) and, when the host has an
# NVIDIA GPU and the NVIDIA container toolkit (CDI), a 'gpu' project that runs Whisper on WebGPU. e2e.sh detects
# the GPU automatically; without one the gpu project simply isn't part of the run.
```

CI runs `.github/workflows/ci.yml` (check, lint, test and coverage, on pull requests and pushes that touch code), `format.yml` (Prettier check on every pull request), `commit-check.yml` (commit rules from `AGENTS.md`) and `security.yml` (dependency audit and secret scan). The e2e suite is not part of CI: run it locally. The site is deployed to GitHub Pages by `.github/workflows/pages.yml` on every push to `main`. Note: the `/ort` runtime files include `.wasm` files of about 27-28 MB each; that is under GitHub's 100 MB per-file limit, but a host with a 25 MB per-file limit would not work.

Layout: `src/lib/{openai,local,audio,format,settings,types}.ts` (engines and helpers), `src/lib/{queue,store,versions,retention,service,pipeline,notify}.ts` (job queue, IndexedDB store, retention rules, glue), `src/components/*`, `e2e/*`.

The opt-in real-model projects (`--project=real --project=subpath`) cover real Whisper, French and Spanish auto-detect, on-device French to English translation, speaker detection against the reference turns, and the sub-path build. The WebGPU `gpu` project only runs when the host GPU is passed into the container.

On-device "Add language" needs the audio language. Results saved by an earlier version of the app may not have it recorded, so the app asks once, stores the answer, and never guesses.

## Test files to try

Sample media for trying the app by hand lives in [`e2e/fixtures/`](e2e/fixtures/) (the same files the tests use):

| File                                                                                                               | Good for                                                                                 |
| ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `hello_conversation.mp3`                                                                                           | a basic transcription                                                                    |
| `speech-fr.mp3`, `speech-es.mp3`                                                                                   | language detection and translation                                                       |
| `two-voices.wav` (+ `two-voices.rttm`, the exact speaker turns)                                                    | speaker identification and review                                                        |
| `video-vp8-opus.webm`, `video-vp9-opus.mp4`, `video-h264-mp3.mp4`, `video-theora-vorbis.ogv`, `video-h264-aac.mp4` | video containers (the AAC one needs Chrome, Firefox or Safari, not open-source Chromium) |

Select several at once to see the queue work.

## Test fixtures and keys

No OpenAI key is needed to build, test or regenerate anything. OpenAI tests run against a mocked endpoint with a fake key, and the
speech fixtures in `e2e/fixtures/` (a two-voice conversation with exact speaker turns, French and Spanish clips) are generated by
`./scripts/gen-fixtures.sh` with Piper, an open-source TTS (voices are downloaded once into `.cache/piper`).

## Publishing

See [docs/PUBLISHING.md](docs/PUBLISHING.md) (GitHub Pages, sub-path build, verification steps).

## License

BSD 3-Clause (see `LICENSE`). Third-party software, models and test-data credits are in `NOTICE`. The speech and translation
models are not part of this repository; they are downloaded by the visitor's browser from Hugging Face on first use.

## Edge container

Every push to `main` publishes `ghcr.io/jlcodesource/vtt-transcribe-web:edge` (amd64): nginx serving the production build on
port 80, with the self-hosted ONNX Runtime wasm. The footer shows `Build <sha>`, and `/version.json` has the full git SHA.
Build and smoke-test it locally (Docker only): `./scripts/container-smoke.sh`.
