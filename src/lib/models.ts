/**
 * Every model the app downloads comes from Hugging Face, by fixed id and commit revision, so a changed or
 * compromised upstream repo cannot silently change what runs in the user's browser. Bump a revision on purpose
 * (and re-run the real-model e2e) when upgrading a model.
 */
const REVISIONS: Record<string, string> = {
  'onnx-community/whisper-tiny': 'ff4177021cc41f7db950912b73ea4fdf7d01d8e7',
  'onnx-community/whisper-base': '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
  'onnx-community/whisper-small': '36050c46d777d46dc4b5f43f6d90574fc38f8732',
  'onnx-community/pyannote-segmentation-3.0': '733a93b6473d019a773298e08cefa686894b1854',
  'Xenova/wavlm-base-plus-sv': 'e61029603001bd11295c36d878698708bf59190f',
};

export function pinnedRevision(id: string): string | undefined {
  return REVISIONS[id];
}

/** Opus-MT model id for a pair like 'en-fr'. The pair is validated so no other path can be built from it. */
export function opusMtId(pair: string): string {
  if (!/^[a-z]{2,3}-[a-z]{2,3}$/.test(pair)) throw new Error(`Not a language pair: ${JSON.stringify(pair)}`);
  return `Xenova/opus-mt-${pair}`;
}
