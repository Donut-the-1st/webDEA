/**
 * The simple radial models (no options): envelopment and multiplier form,
 * any returns to scale and input or output orientation. The page and worker
 * of phase 1 use these; full runs with every pyDEA option go through runDea
 * (run.ts).
 */
import { checkUniqueDmuNames, columnOf } from './data.ts';
import type { DeaData, DmuResult, ModelResult, RadialModelSpec, RunControl } from './data.ts';
import { createContext, runModel } from './models.ts';
import type { ModelSpec } from './models.ts';
import type { Highs } from '../solver/highs.ts';

function solveRadial(
  highs: Highs,
  data: DeaData,
  spec: RadialModelSpec,
  form: 'env' | 'multi',
  control: RunControl,
  tolerance: number,
): ModelResult {
  const n = data.dmus.length;
  if (n === 0) throw new Error('No DMUs');
  checkUniqueDmuNames(data);
  for (const c of [...spec.inputs, ...spec.outputs]) columnOf(data, c);
  const modelSpec: ModelSpec = {
    form,
    orientation: spec.orientation,
    rts: spec.returnsToScale,
    inputs: spec.inputs,
    outputs: spec.outputs,
    nonDiscretionary: new Set(),
    weaklyDisposable: new Set(),
    absBounds: [],
    virtualBounds: [],
    priceRatioBounds: [],
    superEfficiency: false,
    twoPhase: false,
    categorical: null,
    tolerance,
  };
  const ctx = createContext(highs, data);
  let done = 0;
  const run = runModel(ctx, modelSpec, ctx.codeOrder, {
    shouldStop: control.shouldStop,
    onDmuSolved: () => control.onProgress?.(++done, n),
  });
  const result: ModelResult = { spec, form: form === 'env' ? 'envelopment' : 'multiplier', dmus: {} };
  for (const d of ctx.codeOrder) {
    const s = run.first.dmus.get(d)!;
    const entry: DmuResult = { status: s.status === 'notSolved' ? 'error' : s.status };
    if (s.efficiency !== undefined) {
      entry.efficiency = s.efficiency;
      entry.lambdas = Object.fromEntries([...(s.lambdas ?? [])].map(([j, v]) => [data.dmus[j]!, v]));
      entry.inputDuals = s.inputDuals;
      entry.outputDuals = s.outputDuals;
      if (s.vrsDual !== undefined) entry.vrsDual = s.vrsDual;
    }
    result.dmus[data.dmus[d]!] = entry;
  }
  return result;
}

/** Radial envelopment model (pyDEA's EnvelopmentModelBase with its orientation and RTS decorators). */
export function solveEnvelopment(highs: Highs, data: DeaData, spec: RadialModelSpec, control: RunControl = {}): ModelResult {
  return solveRadial(highs, data, spec, 'env', control, 0);
}

/** Radial multiplier model (pyDEA's MultiplierModelBase), with pyDEA's solution check. */
export function solveMultiplier(highs: Highs, data: DeaData, spec: RadialModelSpec, control: RunControl = {}, tolerance = 0): ModelResult {
  return solveRadial(highs, data, spec, 'multi', control, tolerance);
}
