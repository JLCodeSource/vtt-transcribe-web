import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const html = readFileSync('index.html', 'utf8');
const nginx = readFileSync('nginx.conf', 'utf8');

function directives(policy: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of policy.split(';')) {
    const [name, ...vals] = part.trim().split(/\s+/);
    if (name) out[name] = vals;
  }
  return out;
}
const metaPolicy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
const nginxPolicy = /add_header\s+Content-Security-Policy\s+"([^"]+)"/.exec(nginx)?.[1] ?? '';

describe('Content-Security-Policy (index.html meta)', () => {
  const d = directives(metaPolicy);
  it('only allows the origins the app needs', () => {
    expect(d['default-src']).toEqual(["'self'"]);
    expect(d['connect-src']).toEqual(
      expect.arrayContaining(["'self'", 'https://api.openai.com', 'https://huggingface.co']),
    );
    expect(
      d['connect-src'].filter((s) => s.startsWith('http') && !/openai\.com|huggingface\.co|hf\.co/.test(s)),
    ).toEqual([]);
  });
  it('allows no remote scripts and no unsafe-eval', () => {
    expect(d['script-src']).toEqual(["'self'", "'wasm-unsafe-eval'"]);
  });
  it('blocks plugins, base-tag hijacking and form posts', () => {
    expect(d['object-src']).toEqual(["'none'"]);
    expect(d['base-uri']).toEqual(["'self'"]);
    expect(d['form-action']).toEqual(["'none'"]);
  });
});

describe('Content-Security-Policy (nginx.conf)', () => {
  it('sends the same policy as a header, on every response', () => {
    expect(nginxPolicy).not.toBe('');
    const { 'frame-ancestors': _fa, ...header } = directives(nginxPolicy);
    expect(header).toEqual(directives(metaPolicy));
  });
  it('repeats it in every location (nginx add_header is not inherited once a location sets its own)', () => {
    const blocks = [...nginx.matchAll(/location[^{]*\{([^}]*)\}/g)].map((m) => m[1]);
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) expect(b).toContain('Content-Security-Policy');
  });
  it('also sends frame-ancestors, which a meta tag cannot set', () => {
    expect(nginx).toMatch(/Content-Security-Policy "[^"]*frame-ancestors 'none'/);
  });
});
