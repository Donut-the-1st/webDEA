/**
 * Runs DEA models off the main thread. HiGHS solves synchronously, so the
 * page cancels a run by terminating this worker and starting a new one
 * (see src/ui/solver-client.ts).
 */
import { solveEnvelopment, solveMultiplier } from '../core/index.ts';
import type { ModelResult } from '../core/index.ts';
import { createBrowserHighs } from '../solver/browser.ts';
import type { Highs } from '../solver/index.ts';
import type { RunRequest, WorkerMessage } from './protocol.ts';

const post = (message: WorkerMessage) => self.postMessage(message);

let highsReady: Promise<Highs> = createBrowserHighs();

highsReady.then(
  (highs) => post({ type: 'ready', highsVersion: `${highs.version.string} (${highs.version.gitHash})` }),
  (error: unknown) => post({ type: 'error', message: `Could not load HiGHS: ${String(error)}` }),
);

self.addEventListener('message', async (event: MessageEvent<RunRequest>) => {
  const request = event.data;
  if (request.type !== 'run') return;
  try {
    const highs = await highsReady;
    const start = performance.now();
    const results: ModelResult[] = [];
    let lastPost = 0;
    request.specs.forEach((spec, model) => {
      const solve = request.form === 'envelopment' ? solveEnvelopment : solveMultiplier;
      results.push(
        solve(highs, request.data, spec, {
          onProgress: (done, total) => {
            const now = performance.now();
            if (done === total || now - lastPost > 50) {
              lastPost = now;
              post({ type: 'progress', model, models: request.specs.length, done, total });
            }
          },
        }),
      );
    });
    post({ type: 'result', results, milliseconds: performance.now() - start });
  } catch (error) {
    // an aborted Wasm module must not be used again: load a new runtime
    if (error instanceof WebAssembly.RuntimeError) highsReady = createBrowserHighs();
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
});
