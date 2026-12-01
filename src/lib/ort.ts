/** Where the self-hosted ONNX Runtime wasm lives (public/ort), relative to the page so sub-paths work. Never a CDN. */
export const ortWasmPaths = (): string => new URL('ort/', document.baseURI).href;

/** The one transformers.js setup: no local model files, and ONNX Runtime wasm from this origin (never a CDN). */
export function lockDownTransformers(env: {
  allowLocalModels: boolean;
  backends: { onnx: { wasm?: { wasmPaths?: unknown } } };
}): void {
  env.allowLocalModels = false;
  env.backends.onnx.wasm!.wasmPaths = ortWasmPaths();
}
