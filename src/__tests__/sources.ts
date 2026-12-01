import { readdirSync, readFileSync } from 'node:fs';

/** Every app source file (.svelte/.ts) under src/, tests excluded, with its text. For static security checks. */
export function appSources(dir = 'src'): { path: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === '__tests__' ? [] : appSources(path);
    return /\.(svelte|ts)$/.test(e.name) ? [{ path, text: readFileSync(path, 'utf8') }] : [];
  });
}
