/**
 * Owns the worker. Requests are answered by id. Cancelling terminates the
 * worker (HiGHS solves synchronously, so a busy worker cannot read a cancel
 * message), rejects what was pending, and starts a fresh worker.
 *
 * The page downloads the worker's script and HiGHS once and starts every
 * worker from those copies, so that saving and running work after a cancel
 * without a connection, and after the site was updated.
 */
import wasmUrl from 'highs/runtime?url'; // only its address: HiGHS itself runs in the worker
import workerUrl from '../worker/solver.worker.ts?worker&url';
import type { Requests, RequestType, WorkerInit, WorkerMessage, WorkerRequest } from '../worker/protocol.ts';

/** An error pyDEA would report to the user (bad data or parameters), as opposed to a bug. */
export class UserError extends Error {
  override name = 'UserError';
}

interface Pending {
  resolve: (response: unknown) => void;
  reject: (error: Error) => void;
  onProgress?: (done: number, total: number) => void;
}

/** What every worker is started from. */
interface SolverFiles {
  /** The worker script's address: a Blob's, or in development the script's own. */
  scriptUrl: string;
  module: WebAssembly.Module;
}

/** Downloads a file and reads it with `read`. */
async function download<T>(url: string, read: (response: Response) => Promise<T>): Promise<T> {
  const failed = (reason: string, remedy: string) => new Error(`${url.split('/').at(-1)} could not be downloaded (${reason}). ${remedy}`);
  let response: Response;
  try {
    response = await fetch(url);
    if (response.ok) return await read(response);
  } catch (error) {
    throw failed(error instanceof Error ? error.message : String(error), 'Check the internet connection and try again.');
  }
  throw failed(`HTTP status ${response.status}`, 'Try again, or reload the page.');
}

/** Streaming refuses every other type, so a server that gives another one gets the slower way. */
const compile = async (response: Response): Promise<WebAssembly.Module> =>
  response.headers.get('Content-Type') === 'application/wasm' ? WebAssembly.compileStreaming(response) : WebAssembly.compile(await response.arrayBuffer());

async function downloadFiles(): Promise<SolverFiles> {
  // Vite's development server gives modules that import others, which a Blob can't
  const script = import.meta.env.DEV ? null : download(workerUrl, (response) => response.text());
  const [text, module] = await Promise.all([script, download(wasmUrl, compile)]);
  return { scriptUrl: text === null ? workerUrl : URL.createObjectURL(new Blob([text], { type: 'text/javascript' })), module };
}

export class SolverClient {
  /** The running worker; none while the files are downloaded, and after its script failed, until the next request starts another. */
  private worker: Worker | null = null;
  /** A worker is being started, and gets what is in `waiting`. */
  private starting = false;
  /** Requests made while there is no worker. */
  private waiting: WorkerRequest[] = [];
  /** The downloaded files; none before the first download, and after one that failed. */
  private files: SolverFiles | null = null;
  /** A worker has started from `files`, so they are what they should be. */
  private filesWork = false;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  /** Resolves with the HiGHS version once the first worker has loaded it; rejects if it can't. */
  readonly ready: Promise<string>;
  /** Called with the HiGHS version each time a worker has loaded it, also after `ready` was rejected. */
  onVersion: (version: string) => void = () => {};
  private resolveReady!: (version: string) => void;
  private rejectReady!: (error: Error) => void;

  constructor() {
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.ready.catch(() => {}); // callers handle it; avoid an unhandled rejection
    void this.start();
  }

  request<T extends RequestType>(
    type: T,
    request: Requests[T]['request'],
    options: { onProgress?: (done: number, total: number) => void; transfer?: Transferable[] } = {},
  ): Promise<Requests[T]['response']> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (r: unknown) => void, reject, onProgress: options.onProgress });
      const message = { id, type, ...request } as WorkerRequest;
      const transfer = options.transfer ?? [];
      if (this.worker) return this.worker.postMessage(message, { transfer });
      // a copy, as postMessage makes: the page may change the data before the worker has started
      this.waiting.push(structuredClone(message, { transfer }));
      void this.start();
    });
  }

  /** Stops everything the worker is doing. Pending requests reject with an AbortError. */
  cancel(): void {
    this.worker?.terminate();
    this.worker = null;
    this.rejectAll(new DOMException('Cancelled', 'AbortError'));
    void this.start();
  }

  private rejectAll(error: Error): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    this.waiting = [];
    for (const p of pending) p.reject(error);
  }

  /** Starts a worker and gives it what is waiting. A cancel meanwhile only empties `waiting`: the download goes on. */
  private async start(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    try {
      this.files ??= await downloadFiles();
      this.worker = this.createWorker(this.files);
      for (const message of this.waiting) this.worker.postMessage(message);
      this.waiting = [];
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.starting = false;
    }
  }

  private createWorker({ scriptUrl, module }: SolverFiles): Worker {
    const worker = new Worker(scriptUrl, { type: 'module' });
    worker.addEventListener('message', (event: MessageEvent<WorkerMessage>) => this.handle(event.data));
    worker.addEventListener('error', (event) => {
      if (this.worker !== worker) return;
      // a worker whose script failed is dead. The next request starts another:
      // starting it here would repeat without end when the script can't run
      worker.terminate();
      this.worker = null;
      // files that never worked can be something else, such as a network's sign-in page
      if (!this.filesWork) {
        if (!import.meta.env.DEV) URL.revokeObjectURL(scriptUrl);
        this.files = null;
      }
      this.fail(new Error(event.message || 'The solver worker failed to start'));
    });
    worker.postMessage({ type: 'init', module } satisfies WorkerInit);
    return worker;
  }

  private fail(error: Error): void {
    // first, so that the page hears of it while a waiting run is still running
    this.rejectReady(error);
    this.rejectAll(error);
  }

  private handle(message: WorkerMessage): void {
    switch (message.type) {
      case 'ready':
        this.filesWork = true;
        this.onVersion(message.highsVersion);
        this.resolveReady(message.highsVersion);
        break;
      case 'loadError':
        this.rejectReady(new Error(message.message));
        break;
      case 'progress':
        this.pending.get(message.id)?.onProgress?.(message.done, message.total);
        break;
      case 'done': {
        const p = this.pending.get(message.id);
        this.pending.delete(message.id);
        p?.resolve(message.response);
        break;
      }
      case 'failed': {
        const p = this.pending.get(message.id);
        this.pending.delete(message.id);
        p?.reject(message.user ? new UserError(message.message) : new Error(message.message));
        break;
      }
    }
  }
}
