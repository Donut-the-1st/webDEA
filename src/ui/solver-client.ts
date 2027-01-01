/**
 * Owns the worker. Requests are answered by id. Cancelling terminates the
 * worker (HiGHS solves synchronously, so a busy worker cannot read a cancel
 * message), rejects what was pending, and starts a fresh worker.
 *
 * The page downloads the worker's script and HiGHS once and starts every
 * worker from those copies, so that saving and running work after a cancel
 * without a connection, and after the site was updated. Only a run needs HiGHS:
 * files are read and written as soon as there is a worker, also if HiGHS can't
 * be downloaded.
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

/** The address to start workers from: a Blob's, or in development the script's own. */
async function downloadScript(): Promise<string> {
  // Vite's development server gives modules that import others, which a Blob can't
  if (import.meta.env.DEV) return workerUrl;
  const text = await download(workerUrl, (response) => response.text());
  return URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
}

const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

/** Whether the worker needs HiGHS for this request. */
const needsSolver = (message: WorkerRequest): boolean => message.type === 'run';

export class SolverClient {
  /** The running worker; none while its script is downloaded, and after its script failed, until the next request starts another. */
  private worker: Worker | null = null;
  /** A worker is being started, and gets what is in `waiting`. */
  private starting = false;
  /** HiGHS is being downloaded. */
  private loading = false;
  /** Requests made while there is no worker, and runs made while there is no HiGHS. */
  private waiting: WorkerRequest[] = [];
  /** The downloaded script's address; none before the first download, and after one that failed. */
  private scriptUrl: string | null = null;
  /** A worker has answered, so the script is what it should be. */
  private scriptWorks = false;
  /** HiGHS, compiled; none before the first download, and after one that failed. */
  private module: WebAssembly.Module | null = null;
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
      if (this.worker && (this.module || !needsSolver(message))) return this.worker.postMessage(message, { transfer });
      // a copy, as postMessage makes: the page may change the data before the worker gets it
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

  /** Gets what is missing, a worker or HiGHS or both. A cancel meanwhile only empties `waiting`: the downloads go on. */
  private async start(): Promise<void> {
    await Promise.all([this.startWorker(), this.loadSolver()]);
  }

  private async startWorker(): Promise<void> {
    if (this.starting || this.worker) return;
    this.starting = true;
    try {
      this.scriptUrl ??= await downloadScript();
      this.worker = this.createWorker(this.scriptUrl);
      if (this.module) this.giveSolver(this.worker, this.module);
      this.sendWaiting();
    } catch (error) {
      this.fail(asError(error));
    } finally {
      this.starting = false;
    }
  }

  private async loadSolver(): Promise<void> {
    if (this.loading || this.module) return;
    this.loading = true;
    try {
      this.module = await download(wasmUrl, compile);
      if (this.worker) this.giveSolver(this.worker, this.module);
      this.sendWaiting();
    } catch (error) {
      // only the runs that wait for it fail
      this.rejectReady(asError(error));
      const runs = this.waiting.filter(needsSolver);
      this.waiting = this.waiting.filter((message) => !needsSolver(message));
      for (const { id } of runs) {
        const p = this.pending.get(id);
        this.pending.delete(id);
        p?.reject(asError(error));
      }
    } finally {
      this.loading = false;
    }
  }

  /** The worker makes its runtime from this, before any run it is sent. */
  private giveSolver(worker: Worker, module: WebAssembly.Module): void {
    worker.postMessage({ type: 'init', module } satisfies WorkerInit);
  }

  /** Gives the worker, if there is one, the waiting requests that have what they need. */
  private sendWaiting(): void {
    const { worker, module } = this;
    if (!worker) return;
    const ready = this.waiting.filter((message) => module || !needsSolver(message));
    this.waiting = this.waiting.filter((message) => !ready.includes(message));
    for (const message of ready) worker.postMessage(message);
  }

  private createWorker(scriptUrl: string): Worker {
    const worker = new Worker(scriptUrl, { type: 'module' });
    worker.addEventListener('message', (event: MessageEvent<WorkerMessage>) => this.handle(event.data));
    worker.addEventListener('error', (event) => {
      if (this.worker !== worker) return;
      // a worker whose script failed is dead. The next request starts another:
      // starting it here would repeat without end when the script can't run
      worker.terminate();
      this.worker = null;
      // a script that never worked can be something else, such as a network's sign-in page
      if (!this.scriptWorks) {
        if (!import.meta.env.DEV) URL.revokeObjectURL(scriptUrl);
        this.scriptUrl = null;
      }
      this.fail(new Error(event.message || 'The solver worker failed to start'));
    });
    return worker;
  }

  private fail(error: Error): void {
    // first, so that the page hears of it while a waiting run is still running
    this.rejectReady(error);
    this.rejectAll(error);
  }

  private handle(message: WorkerMessage): void {
    this.scriptWorks = true;
    switch (message.type) {
      case 'ready':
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
