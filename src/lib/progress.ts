import { EngineError, type Progress } from './types';

/** Reports how far one model file has downloaded: 0..1, or null when it is not known. */
export type FileProgress = (file: string, fraction: number | null) => void;

/** A transformers.js loader event, as passed to `progress_callback`. */
export interface LoaderEvent {
  status: string;
  file?: string;
  progress?: number;
}

/** Throws the 'aborted' EngineError every stage uses when the user cancels. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new EngineError('Cancelled.', 'aborted');
}

/**
 * Turns transformers.js loader events into per-file fractions: 'progress' is its percentage (0 when missing) and,
 * unless `initiate` is false, 'initiate' is 0. Events without a file are ignored.
 */
export function loaderProgress(onFile: FileProgress, { initiate = true } = {}): (e: LoaderEvent) => void {
  return (e) => {
    if (e.status === 'progress' && e.file) onFile(e.file, (e.progress ?? 0) / 100);
    else if (initiate && e.status === 'initiate' && e.file) onFile(e.file, 0);
  };
}

/**
 * Averages per-file fractions into one 'download' progress report, "Downloading <what>… NN%".
 * A file reported with a null fraction is not counted; with no file counted yet the fraction is null.
 */
export function downloadProgress(what: string, onProgress?: (p: Progress) => void): FileProgress {
  const files = new Map<string, number>();
  return (file, fraction) => {
    if (fraction != null) files.set(file, fraction);
    const all = [...files.values()];
    const avg = all.length ? all.reduce((a, b) => a + b, 0) / all.length : null;
    onProgress?.({
      phase: 'download',
      fraction: avg,
      message: `Downloading ${what}… ${avg == null ? '' : Math.round(avg * 100) + '%'}`,
    });
  };
}
