import { lockDownTransformers } from './ort';
import { EngineError, type Progress, type Segment } from './types';
import { apiBase, bearer, type OpenAIOptions } from './openai';
import { hasOpusMt, opusMtId, pinnedRevision } from './models';
import { LANGUAGES, languageName } from './languages';
import { downloadProgress, loaderProgress, throwIfAborted } from './progress';

export interface TranslateOptions {
  /** language the audio was spoken in (ISO-639-1), when known */
  from?: string;
  to: string;
  onProgress?: (p: Progress) => void;
  signal?: AbortSignal;
}

/** Returns one translated string per input segment, same order. */
export interface Translator {
  translate(segments: Segment[], options: TranslateOptions): Promise<string[]>;
}

export const BATCH_SIZE = 40;

/** Parse `LINE_3: text` replies into an index → text map. Tolerates blank lines and wrapped text. */
export function parseBatch(reply: string): Map<number, string> {
  const out = new Map<number, string>();
  let cur = -1;
  for (const raw of reply.split(/\r?\n/)) {
    const m = raw.match(/^\s*LINE_(\d+):\s*(.*)$/);
    if (m) {
      cur = Number(m[1]);
      out.set(cur, m[2].trim());
    } else if (cur >= 0 && raw.trim()) {
      out.set(cur, `${out.get(cur)} ${raw.trim()}`.trim());
    }
  }
  return out;
}

/** Shares the connection fields (key, local-only baseUrl seam, model, fetch) with the transcription engine. */
export type OpenAITranslatorOptions = Pick<OpenAIOptions, 'apiKey' | 'baseUrl' | 'model' | 'fetchImpl'>;

/** Translates with an OpenAI chat model, in numbered batches (same approach as the Python CLI). */
export class OpenAITranslator implements Translator {
  constructor(private readonly cfg: OpenAITranslatorOptions) {}

  async translate(segments: Segment[], o: TranslateOptions): Promise<string[]> {
    if (!this.cfg.apiKey.trim()) throw new EngineError('Enter your OpenAI API key first.', 'auth');
    const out: string[] = new Array(segments.length).fill('');
    for (let i = 0; i < segments.length; i += BATCH_SIZE) {
      throwIfAborted(o.signal);
      o.onProgress?.({
        phase: 'transcribe',
        fraction: i / segments.length,
        message: `Translating to ${languageName(o.to)}… ${i} of ${segments.length}`,
      });
      const batch = segments.slice(i, i + BATCH_SIZE);
      const reply = await this.chat(batch, o);
      const parsed = parseBatch(reply);
      batch.forEach((s, k) => {
        // fall back to the original line rather than lose it
        out[i + k] = parsed.get(k) || s.text;
      });
    }
    o.onProgress?.({ phase: 'transcribe', fraction: 1, message: 'Done' });
    return out;
  }

  private async chat(batch: Segment[], o: TranslateOptions): Promise<string> {
    const doFetch = this.cfg.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await doFetch(`${apiBase(this.cfg.baseUrl)}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: bearer(this.cfg.apiKey), 'Content-Type': 'application/json' },
        signal: o.signal,
        body: JSON.stringify({
          model: this.cfg.model ?? 'gpt-4o-mini',
          messages: [
            {
              role: 'system',
              content:
                `You are a translator. Translate each line to ${languageName(o.to)}. ` +
                'Keep each line separate and preserve the LINE_N: prefix for each line. ' +
                'Return only the translations with their LINE_N: prefixes, no explanations.',
            },
            { role: 'user', content: batch.map((s, k) => `LINE_${k}: ${s.text.replace(/\s*\n\s*/g, ' ')}`).join('\n') },
          ],
        }),
      });
    } catch {
      throwIfAborted(o.signal);
      throw new EngineError('Could not reach OpenAI. Check your connection and that the API key is valid.', 'network');
    }
    if (res.status === 401) throw new EngineError('OpenAI rejected the API key (401).', 'auth');
    if (res.status === 429) throw new EngineError('OpenAI rate limit or quota reached (429).', 'rate-limit');
    if (!res.ok) throw new EngineError(`OpenAI error ${res.status} while translating.`, 'bad-request');
    const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return body.choices?.[0]?.message?.content ?? '';
  }
}

// ---- on-device ---------------------------------------------------------------------------

/** Translate an array of strings with one Opus-MT pair model (e.g. 'en-fr'). */
export type PairTranslate = ((texts: string[]) => Promise<string[]>) & { dispose?: () => Promise<void> | void };
export interface PairRequest {
  pair: string; // 'en-fr'
  onFile: (file: string, fraction: number | null) => void;
}
export type PairFactory = (req: PairRequest) => Promise<PairTranslate>;

export const defaultPairFactory: PairFactory = async ({ pair, onFile }) => {
  const tf = await import('@huggingface/transformers');
  lockDownTransformers(tf.env);
  const id = opusMtId(pair);
  const t = await tf.pipeline('translation', id, {
    revision: pinnedRevision(id),
    dtype: 'q8',
    progress_callback: loaderProgress(onFile, { initiate: false }),
  } as never);
  const run: PairTranslate = async (texts) => {
    const res = await (t as unknown as (x: string[], o: object) => Promise<Array<{ translation_text: string }>>)(
      texts,
      {
        max_new_tokens: 256,
      },
    );
    return res.map((r) => r.translation_text);
  };
  run.dispose = () => (t as unknown as { dispose(): Promise<void> }).dispose();
  return run;
};

/** Opus-MT pairs needed to go from one language to another: direct with English, otherwise via English. */
export function hopsFor(from: string, to: string): string[] {
  return from === 'en' || to === 'en' ? [`${from}-${to}`] : [`${from}-en`, `en-${to}`];
}

/** The language a transcript is in for translation: unknown or automatic counts as English. */
const sourceLanguage = (from?: string) => (!from || from === 'auto' ? 'en' : from);

/** Whether on-device translation can go from one language to another, i.e. every hop has a pinned Opus-MT model. */
export function canTranslateLocally(from: string, to: string): boolean {
  return from === to || hopsFor(from, to).every(hasOpusMt);
}

/** The languages on-device translation can reach from `from`; an unknown or automatic source counts as English. */
export function localTargets(from: string): Array<[string, string]> {
  const source = sourceLanguage(from);
  return LANGUAGES.filter(([to]) => canTranslateLocally(source, to));
}

/**
 * Translates on this device with small Opus-MT models (~75 MB per direction). Pairs that do not
 * involve English are routed through English (two hops).
 */
export class LocalTranslator implements Translator {
  private readonly cache = new Map<string, Promise<PairTranslate>>();
  constructor(private readonly factory: PairFactory = globalFactory() ?? defaultPairFactory) {}

  async translate(segments: Segment[], o: TranslateOptions): Promise<string[]> {
    const from = sourceLanguage(o.from);
    if (from === o.to) return segments.map((s) => s.text);
    const hops = hopsFor(from, o.to);
    let texts = segments.map((s) => s.text);
    for (let h = 0; h < hops.length; h++) {
      const run = await this.pair(hops[h], o);
      const out: string[] = [];
      for (let i = 0; i < texts.length; i += 8) {
        throwIfAborted(o.signal);
        o.onProgress?.({
          phase: 'transcribe',
          fraction: (h + i / texts.length) / hops.length,
          message: `Translating to ${languageName(o.to)}… ${i} of ${texts.length}`,
        });
        out.push(...(await run(texts.slice(i, i + 8))));
      }
      texts = out;
    }
    o.onProgress?.({ phase: 'transcribe', fraction: 1, message: 'Done' });
    return texts;
  }

  /** Free the translation models' memory. */
  async dispose(): Promise<void> {
    const all = [...this.cache.values()];
    this.cache.clear();
    for (const p of all) {
      try {
        await (await p)?.dispose?.();
      } catch {
        /* ignore */
      }
    }
  }

  private pair(pair: string, o: TranslateOptions): Promise<PairTranslate> {
    let p = this.cache.get(pair);
    if (!p) {
      o.onProgress?.({
        phase: 'download',
        fraction: 0,
        message: `Loading translation model ${pair} (≈ 75 MB, cached after first use)…`,
      });
      p = this.factory({
        pair,
        onFile: downloadProgress('translation model', o.onProgress),
      }).catch((e: unknown) => {
        this.cache.delete(pair);
        throw new EngineError(
          `No on-device translation model for ${pair.replace('-', ' → ')} could be loaded (${e instanceof Error ? e.message : String(e)}). Try OpenAI mode, which supports every language.`,
          'engine',
        );
      });
      this.cache.set(pair, p);
    }
    return p;
  }
}

function globalFactory(): PairFactory | undefined {
  return (globalThis as { __VTT_TRANSLATE_FACTORY__?: PairFactory }).__VTT_TRANSLATE_FACTORY__;
}
