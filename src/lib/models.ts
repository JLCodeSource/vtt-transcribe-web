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
  'Xenova/opus-mt-en-es': '4b002a4c7edd54a7ced58877258b87f7efd3f892',
  'Xenova/opus-mt-es-en': 'eadfd7c658a9d8929ac3b8e996b68a68e2c7d480',
  'Xenova/opus-mt-en-fr': '28726206f80896b90035bd99cccd5cc1e151f916',
  'Xenova/opus-mt-fr-en': '6b166a182780e118c997879d0ad5be4b53671644',
  'Xenova/opus-mt-en-de': '1ca130c44c4c5441ef16d48aae521a424ab644f7',
  'Xenova/opus-mt-de-en': '399dfd68706739fffd503f876093e455ae268a06',
  'Xenova/opus-mt-en-it': '075406e3c8c2c30634d4a1bd8f00c21d9e162011',
  'Xenova/opus-mt-it-en': 'fd0b89b9c052adc1f2f64152f555aa17353728be',
  'Xenova/opus-mt-en-nl': 'c3a0541231a7329b4492809fc2bd7ab7d2ceb0bc',
  'Xenova/opus-mt-nl-en': '82c42d95d1508037cbe7172d85fd4e940a2f3584',
  'Xenova/opus-mt-ja-en': '1a906cfaaf7c8f4193f67f5885c082aa6dbd9d16',
  'Xenova/opus-mt-en-zh': '046f55aec303cdee3e0318604406d4df20f1e8ea',
  'Xenova/opus-mt-zh-en': '39d480d52a9ea3065a1f117adfe4dbc55de10e6f',
  'Xenova/opus-mt-en-ar': '034a684356c19021a187cda4d7f823298b913921',
  'Xenova/opus-mt-ar-en': '09c7556866400dcc53562ba8d7035119e7d9a2c1',
  'Xenova/opus-mt-en-hi': '7aad72006a1588a9c3485ed6203aed99eebbc872',
  'Xenova/opus-mt-hi-en': '99853100ed9d932987a6816e8cf7b1b6742a6116',
  'Xenova/opus-mt-en-ru': 'e050376e960175e8ddc5cff85025dc8436cddd68',
  'Xenova/opus-mt-ru-en': 'afe8c6c738ec81b6d033fd8f44f9678a639a7c67',
};

export function pinnedRevision(id: string): string | undefined {
  return REVISIONS[id];
}

const opusRepo = (pair: string) => `Xenova/opus-mt-${pair}`;

/** Whether a pair like 'en-fr' has a pinned Opus-MT model, i.e. one that exists upstream and may be loaded. */
export function hasOpusMt(pair: string): boolean {
  return opusRepo(pair) in REVISIONS;
}

/** Opus-MT model id for a pair like 'en-fr'. The pair is validated so no other path can be built from it, and
 * it must have a pinned revision, so an unpinned model is never loaded. */
export function opusMtId(pair: string): string {
  if (!/^[a-z]{2,3}-[a-z]{2,3}$/.test(pair)) throw new Error(`Not a language pair: ${JSON.stringify(pair)}`);
  const id = opusRepo(pair);
  if (!REVISIONS[id]) throw new Error(`No pinned revision for translation model ${id}`);
  return id;
}
