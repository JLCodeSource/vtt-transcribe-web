/** Build identity, read from /version.json (written at build time from the git SHA). */
export interface BuildVersion {
  sha: string;
  short: string;
}

export async function loadVersion(_fetchFn: typeof fetch = fetch): Promise<BuildVersion | null> {
  return null;
}
