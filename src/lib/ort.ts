/** Where the self-hosted ONNX Runtime wasm lives (public/ort), relative to the page so sub-paths work. Never a CDN. */
export const ortWasmPaths = (): string => new URL('ort/', document.baseURI).href;
