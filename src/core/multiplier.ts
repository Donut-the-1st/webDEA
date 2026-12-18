/**
 * Radial multiplier models (CRS and VRS, input and output orientation),
 * built like pyDEA's MultiplierModelBase with MultiplierInputOrientedModel /
 * MultiplierOutputOrientedModel and MultiplierModelVRSDecorator.
 *
 * Columns: input weights (pyDEA's eta) in name order, output weights (mu) in
 * name order, then (VRS) a free variable w. Rows: one per DMU,
 * sum_r mu_r y_rj - sum_i eta_i x_ij (+ w | - w) <= 0, then the
 * normalisation row.
 *
 * Input orientation:  max sum_r mu_r y_r0 + w   s.t. sum_i eta_i x_i0 = 1.
 * Output orientation: min sum_i eta_i x_i0 + w  s.t. sum_r mu_r y_r0 = 1.
 *
 * pyDEA creates the DMU rows in string-hash order; webDEA uses its DMU code
 * order. The rows are the same, but their order can change which of several
 * optimal weight vectors HiGHS returns. Scores do not depend on it.
 *
 * Not yet ported (phase 2): pyDEA's multiplier solution check
 * (multiplier_solution_check.py: check_primal, select_bounded_solution) and
 * the re-solve with stricter options (MultiplierModelBase._resolve_if_inaccurate).
 */
import { checkUniqueDmuNames, columnOf, inNameOrder, normalizeScore, pyDeaCodeOrder } from './data.ts';
import type { DeaData, DmuResult, ModelResult, RadialModelSpec, RunControl } from './data.ts';
import type { Highs } from '../solver/highs.ts';
import { ReusableLp } from '../solver/lp.ts';
import type { RowInput } from '../solver/lp.ts';

export function solveMultiplier(
  highs: Highs,
  data: DeaData,
  spec: RadialModelSpec,
  control: RunControl = {},
  tolerance = 0,
): ModelResult {
  const n = data.dmus.length;
  if (n === 0) throw new Error('No DMUs');
  checkUniqueDmuNames(data);
  const order = pyDeaCodeOrder(n, data.categories.length);
  const inputs = inNameOrder(spec.inputs);
  const outputs = inNameOrder(spec.outputs);
  const inCols = inputs.map((c) => columnOf(data, c));
  const outCols = outputs.map((c) => columnOf(data, c));
  const nIn = inputs.length;
  const nOut = outputs.length;
  const vrs = spec.returnsToScale === 'VRS';
  const vrsCol = vrs ? nIn + nOut : -1;
  const numCols = nIn + nOut + (vrs ? 1 : 0);
  const input = spec.orientation === 'input';
  const value = (dmu: number, col: number) => data.values[dmu]![col]!;

  const rows: RowInput[] = order.map((dmu) => {
    const cols: number[] = [];
    const values: number[] = [];
    outCols.forEach((c, r) => (cols.push(nIn + r), values.push(value(dmu, c))));
    inCols.forEach((c, i) => (cols.push(i), values.push(-value(dmu, c))));
    if (vrs) (cols.push(vrsCol), values.push(input ? 1 : -1));
    return { lower: -Infinity, upper: 0, cols, values };
  });
  const normRow = rows.length;
  const first = order[0]!;
  const normalisation = (dmu: number): RowInput =>
    input
      ? { lower: 1, upper: 1, cols: inCols.map((_, i) => i), values: inCols.map((c) => value(dmu, c)) }
      : { lower: 1, upper: 1, cols: outCols.map((_, r) => nIn + r), values: outCols.map((c) => value(dmu, c)) };
  rows.push(normalisation(first));
  const objective = (dmu: number): number[] => {
    const cost = new Array(numCols).fill(0);
    if (input) outCols.forEach((c, r) => (cost[nIn + r] = value(dmu, c)));
    else inCols.forEach((c, i) => (cost[i] = value(dmu, c)));
    if (vrs) cost[vrsCol] = 1;
    return cost;
  };
  const lower = new Array(numCols).fill(tolerance);
  const upper = new Array(numCols).fill(Infinity);
  if (vrs) lower[vrsCol] = -Infinity;
  const lp = new ReusableLp(highs, {
    sense: input ? 'maximize' : 'minimize',
    cost: objective(first),
    colLower: lower,
    colUpper: upper,
    rows,
  });

  const result: ModelResult = { spec, form: 'multiplier', dmus: {} };
  try {
    order.forEach((dmu, count) => {
      if (control.shouldStop?.()) throw new DOMException('Run cancelled', 'AbortError');
      const norm = normalisation(dmu);
      norm.cols.forEach((col, k) => lp.setCoefficient(normRow, col, norm.values[k]!));
      objective(dmu).forEach((c, col) => lp.setCost(col, c));
      const sol = lp.solve();
      const entry: DmuResult = { status: sol.status };
      if (sol.status === 'optimal') {
        const obj = sol.objective;
        entry.efficiency = normalizeScore(input ? obj : obj === 0 ? Infinity : 1 / obj);
        entry.inputDuals = Object.fromEntries(inputs.map((c, i) => [c, sol.colValue[i]!]));
        entry.outputDuals = Object.fromEntries(outputs.map((c, r) => [c, sol.colValue[nIn + r]!]));
        if (vrs) entry.vrsDual = sol.colValue[vrsCol]!;
      }
      result.dmus[data.dmus[dmu]!] = entry;
      control.onProgress?.(count + 1, n);
    });
  } catch (error) {
    // after a Wasm abort, disposing can throw too; report the first error
    try {
      lp.dispose();
    } catch {
      // ignore
    }
    throw error;
  }
  lp.dispose();
  return result;
}
