# Publishing vtt-transcribe-web on GitHub Pages

**Live:** https://jlcodesource.github.io/vtt-transcribe-web/. It is deployed by `.github/workflows/pages.yml` on every
push to `main` (Pages source: GitHub Actions). This page explains how to publish your own copy.

The site is fully static (`dist/`). It must be served from a sub-path (`https://<user>.github.io/<repo>/`); the build
uses relative URLs, and the `subpath` e2e project proves that shape works, including the real models.

## Before you publish

- Check `LICENSE` (BSD-3-Clause) and `NOTICE` (third-party software, model and fixture credits) cover what you ship.
- Scan the full git history for secrets (for example with gitleaks) before making a repository public: anyone can then
  read all of it.
- Run `./scripts/e2e.sh` (unit and e2e tests, including real models; the GPU project runs when a GPU is present).
- Read the README once as a stranger would, and check that no private hostnames or local paths remain.

## Deploy: pick one

### A. Pages from the `gh-pages` branch (no workflow files)

```bash
# build in the container, then push dist/ as an orphan branch
docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/w -w /w node:22-slim npx vite build
cd dist && touch .nojekyll && git init -q -b gh-pages && git add -A \
  && git commit -q -m "Deploy" && git push -f git@github.com:<user>/<repo>.git gh-pages && cd ..
```

The force-push targets the throwaway `gh-pages` branch only, never `main`. Then set Settings → Pages → Source to
_Deploy from a branch_ → `gh-pages` / `(root)`. If the Pages build does not start, enable Actions for the repository
(free on public repositories).

### B. Pages via a GitHub Actions workflow (rebuilds on every push to `main`)

Set Settings → Pages → Source to _GitHub Actions_ and use [`.github/workflows/pages.yml`](../.github/workflows/pages.yml):
it runs `npm ci && npm run build`, uploads `dist/` as the Pages artifact and deploys it. It builds and deploys only;
run the tests locally (`./scripts/e2e.sh`) or rely on CI.

## Verify the live site

1. Open the site in Chrome.
2. DevTools → Network: only your origin, `huggingface.co` / `*.hf.co`, and (OpenAI mode) `api.openai.com`.
3. Work through the sample files in the README's "Test files to try": on-device transcription, French detection and
   translation, speaker review, and optionally the OpenAI path with your own key.
4. Confirm the first on-device run downloads models and the second run reuses the browser cache.

## Take it down

Settings → Pages → Unpublish, or delete the `gh-pages` branch, or set the repository back to private.

## Caveats

- GitHub Pages' terms cover static project and personal sites, not running a commercial service. For a paid product,
  host the build on another static host (no code changes; the Content-Security-Policy can then also be sent as a header,
  as `nginx.conf` does for the edge container).
- Pages cannot set HTTP headers, so the Content-Security-Policy stays in the `<meta>` tag.
- Models load from huggingface.co at runtime; if Hugging Face is unreachable the on-device engine cannot start.
