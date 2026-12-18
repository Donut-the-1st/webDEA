/** Messages between the page and the solver worker. */
import type { DeaData, ModelResult, RadialModelSpec } from '../core/index.ts';

export interface RunRequest {
  type: 'run';
  data: DeaData;
  form: 'envelopment' | 'multiplier';
  specs: RadialModelSpec[];
}

export type WorkerMessage =
  | { type: 'ready'; highsVersion: string }
  | { type: 'progress'; model: number; models: number; done: number; total: number }
  | { type: 'result'; results: ModelResult[]; milliseconds: number }
  | { type: 'error'; message: string };
