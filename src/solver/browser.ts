/**
 * Makes HiGHS in the worker from the module that the page downloaded and
 * compiled (src/ui/solver-client.ts), so that nothing is downloaded here.
 *
 * highs-js ignores `wasmBinary` and `wasmModule` in this build, so the module
 * goes in through Emscripten's `instantiateWasm`. `locateFile` is still
 * needed: without it highs-js looks for the file beside its own script, and a
 * worker started from a Blob has no address to look beside.
 */
import wasmUrl from 'highs/runtime?url';
import { createHighs } from './highs.ts';
import type { Highs, InitOptions } from './highs.ts';

/** Emscripten's hook, which highs-js passes on but does not declare. */
interface ModuleOptions extends InitOptions {
  instantiateWasm: (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) => void;
}

/** A new HiGHS runtime, with its own memory. */
export function createBrowserHighs(module: WebAssembly.Module): Promise<Highs> {
  const options: ModuleOptions = {
    locateFile: () => wasmUrl,
    // not asynchronous, so that an error here rejects the promise instead of leaving it waiting
    instantiateWasm: (imports, done) => done(new WebAssembly.Instance(module, imports)),
  };
  return createHighs(options);
}
