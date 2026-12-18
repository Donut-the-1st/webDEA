/**
 * Loads HiGHS in a browser or worker. Vite emits highs.wasm as a hashed asset
 * under the site's base path (BASE_PATH, /<repo>/ on GitHub Pages), and this
 * URL points to it.
 */
import wasmUrl from 'highs/runtime?url';
import { createHighs } from './highs.ts';
import type { Highs } from './highs.ts';

export function createBrowserHighs(): Promise<Highs> {
  return createHighs({ locateFile: () => wasmUrl });
}
