/**
 * Loading the HiGHS WebAssembly module (highs-js).
 *
 * The package version is pinned to 1.16.1, which embeds HiGHS 1.16.1
 * (git hash ae2dc9e), the same solver as pyDEA's pinned highspy 1.16.1.
 * Replaying pyDEA's HiGHS calls through this build gives bit-identical
 * results (docs/decisions/0001-highs-js-and-toolchain.md). Change the pin
 * only after comparing results again.
 */
import loadHighs from 'highs';
import type { Highs, InitOptions } from 'highs';

export type { Highs, InitOptions };

/** Loads a new HiGHS runtime. Each runtime has its own Wasm memory. */
export function createHighs(options: InitOptions = {}): Promise<Highs> {
  return loadHighs(options);
}
