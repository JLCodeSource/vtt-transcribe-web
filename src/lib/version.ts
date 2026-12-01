/** Build identity, read from version.json (written at build time from the git SHA). */
export interface BuildVersion {
  sha: string;
  short: string;
}

/** Relative URL, so it resolves under any sub-path (GitHub Pages) as well as at the root (edge container). */
export async function loadVersion(fetchFn: typeof fetch = fetch): Promise<BuildVersion | null> {
  const res = await fetchFn('./version.json', { cache: 'no-store' });
  const body = (await res.json()) as { sha: string };
  return { sha: body.sha, short: body.sha.slice(0, 7) };
}

export function versionLabel(_v: BuildVersion | null): string {
  return '';
}
