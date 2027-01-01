/**
 * Reads data files, runs DEA models and writes files off the main thread.
 * HiGHS solves synchronously, so the page cancels a run by terminating this
 * worker and starting a new one (see src/ui/solver-client.ts). The page starts
 * it from a Blob, so it must not download anything or use relative addresses.
 */
import { DeaError, runDea } from '../core/index.ts';
import { dataFileBytes, readDataFile, solutionFile, solutionSheets, xlsxSheetNames } from '../io/index.ts';
import { createBrowserHighs } from '../solver/browser.ts';
import type { Highs } from '../solver/index.ts';
import type { Requests, RequestType, WorkerInit, WorkerMessage, WorkerRequest } from './protocol.ts';

const post = (message: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

/** HiGHS's compiled module and the runtime made from it, both set by `init`, which comes before any run. Files need neither. */
let highsModule: WebAssembly.Module;
let highsReady: Promise<Highs>;

function init(message: WorkerInit): void {
  highsModule = message.module;
  highsReady = createBrowserHighs(highsModule);
  highsReady.then(
    (highs) => post({ type: 'ready', highsVersion: `${highs.version.string} (${highs.version.gitHash})` }),
    (error: unknown) => post({ type: 'loadError', message: `Could not load HiGHS: ${String(error)}` }),
  );
}

type Handlers = { [T in RequestType]: (request: Requests[T]['request'], id: number) => Promise<Requests[T]['response']> };

const handlers: Handlers = {
  sheetNames: ({ bytes }) => xlsxSheetNames(bytes),
  readData: ({ fileName, bytes, sheet, decimalMark, headingRow }) => readDataFile(fileName, bytes, sheet, decimalMark, headingRow),
  async run({ input, params }, id) {
    const highs = await highsReady;
    const runDate = new Date();
    const start = performance.now();
    let lastPost = 0;
    const outcome = runDea(highs, input.data, params, {
      control: {
        onProgress: (done, total) => {
          const now = performance.now();
          if (done === total || now - lastPost > 50) {
            lastPost = now;
            post({ type: 'progress', id, done, total });
          }
        },
      },
    });
    const milliseconds = performance.now() - start;
    const sheets = solutionSheets({ outcome, input, params, runDate, seconds: milliseconds / 1000 });
    return { sheets, warnings: outcome.warnings, errors: outcome.errors, milliseconds, models: outcome.models.length };
  },
  solutionFile: ({ sheets, params, format, csvStyle }) => solutionFile(sheets, params, format, csvStyle),
  dataFile: ({ fileName, table, sheet, existing }) => dataFileBytes(fileName, table, sheet, existing),
};

self.addEventListener('message', async (event: MessageEvent<WorkerInit | WorkerRequest>) => {
  if (event.data.type === 'init') return init(event.data);
  const { id, type, ...request } = event.data;
  try {
    const handler = handlers[type] as (request: unknown, id: number) => Promise<unknown>;
    const response = await handler(request, id);
    const transfer = response instanceof Uint8Array ? [response.buffer] : [];
    post({ type: 'done', id, response }, transfer as Transferable[]);
  } catch (error) {
    // an aborted Wasm module must not be used again: load a new runtime
    if (error instanceof WebAssembly.RuntimeError) highsReady = createBrowserHighs(highsModule);
    post({
      type: 'failed',
      id,
      message: error instanceof Error ? error.message : String(error),
      user: error instanceof DeaError,
    });
  }
});
