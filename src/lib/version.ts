/** Build identity, read from version.json (written at build time from the git SHA). */
export interface BuildVersion {
  sha: string;
  short: string;
}

const SHORT_SHA_LENGTH = 7;

/** Relative URL, so it resolves under any sub-path (GitHub Pages) as well as at the root (edge container). */
export async function loadVersion(fetchFn: typeof fetch = fetch): Promise<BuildVersion | null> {
  try {
    const res = await fetchFn('./version.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as { sha?: unknown };
    if (typeof body.sha !== 'string' || !body.sha) return null;
    return { sha: body.sha, short: body.sha.slice(0, SHORT_SHA_LENGTH) };
  } catch {
    return null;
  }
}

export const versionLabel = (v: BuildVersion | null): string => (v ? `Build ${v.short}` : '');
