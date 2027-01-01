/**
 * The worker's start: it makes HiGHS from the compiled module that the page
 * sends first, and makes a new one from the same module after a Wasm abort.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { WorkerMessage } from '../src/worker/protocol.ts';

const runtimes: unknown[] = [];
vi.mock('../src/core/index.ts', async (original) => ({
  ...(await original<typeof import('../src/core/index.ts')>()),
  runDea: (highs: unknown) => {
    runtimes.push(highs);
    throw new WebAssembly.RuntimeError('Aborted');
  },
}));

const posted: WorkerMessage[] = [];
let send!: (data: unknown) => void;

beforeEach(() => {
  vi.stubGlobal('self', {
    postMessage: (message: WorkerMessage) => posted.push(message),
    addEventListener: (_type: string, listener: (event: { data: unknown }) => void) => (send = (data) => listener({ data })),
  });
});
afterEach(() => vi.unstubAllGlobals());

test('HiGHS is made after init, and again from the same module after an abort', async () => {
  const wasm = createRequire(import.meta.url).resolve('highs/runtime');
  const module = await WebAssembly.compile(fs.readFileSync(wasm));
  const instances = vi.spyOn(WebAssembly, 'Instance');
  await import('../src/worker/solver.worker.ts');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(posted).toEqual([]); // nothing is loaded before init

  send({ type: 'init', module });
  await vi.waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]).toMatchObject({ type: 'ready', highsVersion: expect.stringContaining('ae2dc9e') });

  for (const id of [1, 2]) {
    send({ id, type: 'run', input: { data: {} }, params: {} });
    await vi.waitFor(() => expect(posted.at(-1)).toMatchObject({ type: 'failed', id, user: false }));
  }
  expect(runtimes).toHaveLength(2);
  expect(runtimes[1]).not.toBe(runtimes[0]);
  await vi.waitFor(() => expect(instances).toHaveBeenCalledTimes(3));
  for (const [used] of instances.mock.calls) expect(used).toBe(module);
});
