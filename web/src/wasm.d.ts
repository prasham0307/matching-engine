// The generated Emscripten glue has no type declarations of its own; src/lob.d.ts describes what
// it returns. '@lob-wasm' is an alias for src/wasm/lob.mjs (vite.config.ts).
declare module '@lob-wasm' {
  const createLob: () => Promise<unknown>;
  export default createLob;
}
