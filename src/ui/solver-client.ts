/**
 * Owns the worker. Requests are answered by id. Cancelling terminates the
 * worker (HiGHS solves synchronously, so a busy worker cannot read a cancel
 * message), rejects what was pending, and starts a fresh worker, which
 * reloads HiGHS from the browser cache.
 */
import type { Requests, RequestType, WorkerMessage, WorkerRequest } from '../worker/protocol.ts';

/** An error pyDEA would report to the user (bad data or parameters), as opposed to a bug. */
export class UserError extends Error {
  override name = 'UserError';
}

interface Pending {
  resolve: (response: unknown) => void;
  reject: (error: Error) => void;
  onProgress?: (done: number, total: number) => void;
}

export class SolverClient {
  /** The running worker; none after its script failed, until the next request starts another. */
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  /** Resolves with the HiGHS version once the first worker has loaded it; rejects if it can't. */
  readonly ready: Promise<string>;
  private resolveReady!: (version: string) => void;
  private rejectReady!: (error: Error) => void;

  constructor() {
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.ready.catch(() => {}); // callers handle it; avoid an unhandled rejection
    this.start();
  }

  request<T extends RequestType>(
    type: T,
    request: Requests[T]['request'],
    options: { onProgress?: (done: number, total: number) => void; transfer?: Transferable[] } = {},
  ): Promise<Requests[T]['response']> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (r: unknown) => void, reject, onProgress: options.onProgress });
      (this.worker ?? this.start()).postMessage({ id, type, ...request } as WorkerRequest, { transfer: options.transfer ?? [] });
    });
  }

  /** Stops everything the worker is doing. Pending requests reject with an AbortError. */
  cancel(): void {
    this.worker?.terminate();
    this.rejectAll(new DOMException('Cancelled', 'AbortError'));
    this.start();
  }

  private rejectAll(error: Error): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) p.reject(error);
  }

  private start(): Worker {
    const worker = new Worker(new URL('../worker/solver.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    worker.addEventListener('message', (event: MessageEvent<WorkerMessage>) => this.handle(event.data));
    worker.addEventListener('error', (event) => {
      if (this.worker !== worker) return;
      const error = new Error(event.message || 'The solver worker failed to start');
      // first, so that the page hears of it while a waiting run is still running
      this.rejectReady(error);
      this.rejectAll(error);
      // a worker whose script failed is dead. The next request starts another:
      // starting it here would repeat without end when the script can't be
      // loaded (offline, or replaced by a new version of the site)
      worker.terminate();
      this.worker = null;
    });
    return worker;
  }

  private handle(message: WorkerMessage): void {
    switch (message.type) {
      case 'ready':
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
