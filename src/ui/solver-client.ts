/**
 * Owns the solver worker. Cancelling terminates the worker (HiGHS solves
 * synchronously, so a busy worker cannot read a cancel message) and starts a
 * fresh one, which reloads HiGHS from the browser cache.
 */
import type { ModelResult } from '../core/index.ts';
import type { RunRequest, WorkerMessage } from '../worker/protocol.ts';

export interface RunHandlers {
  onProgress(fraction: number, label: string): void;
}

export class SolverClient {
  private worker!: Worker;
  private pending: { resolve: (r: { results: ModelResult[]; milliseconds: number }) => void; reject: (e: Error) => void; handlers: RunHandlers } | undefined;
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

  run(request: Omit<RunRequest, 'type'>, handlers: RunHandlers): Promise<{ results: ModelResult[]; milliseconds: number }> {
    if (this.pending) return Promise.reject(new Error('A run is already in progress'));
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject, handlers };
      this.worker.postMessage({ type: 'run', ...request } satisfies RunRequest);
    });
  }

  cancel(): void {
    this.worker.terminate();
    const pending = this.pending;
    this.pending = undefined;
    pending?.reject(new DOMException('Run cancelled', 'AbortError'));
    this.start();
  }

  private start(): void {
    this.worker = new Worker(new URL('../worker/solver.worker.ts', import.meta.url), { type: 'module' });
    this.worker.addEventListener('message', (event: MessageEvent<WorkerMessage>) => this.handle(event.data));
    this.worker.addEventListener('error', (event) => {
      const error = new Error(event.message || 'Solver worker failed to start');
      const pending = this.pending;
      this.pending = undefined;
      pending?.reject(error);
      this.rejectReady(error);
      // a worker whose script failed is dead: replace it for the next run
      this.worker.terminate();
      this.start();
    });
  }

  private handle(message: WorkerMessage): void {
    switch (message.type) {
      case 'ready':
        this.resolveReady(message.highsVersion);
        break;
      case 'progress':
        this.pending?.handlers.onProgress(
          (message.model + message.done / message.total) / message.models,
          `Model ${message.model + 1} of ${message.models}: DMU ${message.done} of ${message.total}`,
        );
        break;
      case 'result': {
        const pending = this.pending;
        this.pending = undefined;
        pending?.resolve(message);
        break;
      }
      case 'error': {
        const pending = this.pending;
        this.pending = undefined;
        if (pending) pending.reject(new Error(message.message));
        else this.rejectReady(new Error(message.message)); // HiGHS failed to load
        break;
      }
    }
  }
}
