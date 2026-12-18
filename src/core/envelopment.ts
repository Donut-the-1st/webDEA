/**
 * Radial envelopment models (CRS and VRS, input and output orientation),
 * built like pyDEA's EnvelopmentModelBase with EnvelopmentModelInputOriented /
 * EnvelopmentModelOutputOriented and EnvelopmentModelVRSDecorator.
 *
 * Columns: the objective variable (theta or phi), then one lambda per DMU in
 * pyDEA's name order. Rows: one per output category, then one per input
 * category, then (VRS) the convexity row sum(lambda) = 1.
 *
 * Input orientation:  min theta  s.t. sum_j lambda_j y_rj >= y_r0,
 *                                     theta x_i0 - sum_j lambda_j x_ij >= 0,
 *                                     0 <= theta <= 1.
 * Output orientation: max phi    s.t. -phi y_r0 + sum_j lambda_j y_rj >= 0,
 *                                     -sum_j lambda_j x_ij >= -x_i0, phi >= 1.
 */
import { checkUniqueDmuNames, columnOf, normalizeScore, pyDeaCodeOrder, ZERO_TOLERANCE } from './data.ts';
import type { DeaData, DmuResult, ModelResult, RadialModelSpec, RunControl } from './data.ts';
import type { Highs } from '../solver/highs.ts';
import { ReusableLp } from '../solver/lp.ts';
import type { RowInput } from '../solver/lp.ts';

export function solveEnvelopment(
  highs: Highs,
  data: DeaData,
  spec: RadialModelSpec,
  control: RunControl = {},
): ModelResult {
  const n = data.dmus.length;
  if (n === 0) throw new Error('No DMUs');
  checkUniqueDmuNames(data);
  const order = pyDeaCodeOrder(n, data.categories.length); // lambda column order and solve order
  const lambdaCol = new Array<number>(n);
  order.forEach((dmu, k) => (lambdaCol[dmu] = 1 + k));
  const outCols = spec.outputs.map((c) => columnOf(data, c));
  const inCols = spec.inputs.map((c) => columnOf(data, c));
  const input = spec.orientation === 'input';
  const first = order[0]!;
  const value = (dmu: number, col: number) => data.values[dmu]![col]!;

  const rows: RowInput[] = [];
  // rows are built with the first DMU in solve order; pyDEA builds them with
  // an arbitrary DMU but updates them before the first solve
  for (const c of outCols) {
    const cols = input ? [] : [0];
    const values = input ? [] : [-value(first, c)];
    for (let j = 0; j < n; j++) {
      cols.push(lambdaCol[j]!);
      values.push(value(j, c));
    }
    rows.push({ lower: input ? value(first, c) : 0, upper: Infinity, cols, values });
  }
  for (const c of inCols) {
    const cols = input ? [0] : [];
    const values = input ? [value(first, c)] : [];
    for (let j = 0; j < n; j++) {
      cols.push(lambdaCol[j]!);
      values.push(-value(j, c));
    }
    rows.push({ lower: input ? 0 : -value(first, c), upper: Infinity, cols, values });
  }
  const vrsRow = spec.returnsToScale === 'VRS' ? rows.length : -1;
  if (vrsRow >= 0) {
    rows.push({ lower: 1, upper: 1, cols: order.map((_, k) => 1 + k), values: new Array(n).fill(1) });
  }
  const cost = new Array(n + 1).fill(0);
  cost[0] = 1;
  const lp = new ReusableLp(highs, {
    sense: input ? 'minimize' : 'maximize',
    cost,
    colLower: [input ? 0 : 1, ...new Array(n).fill(0)],
    colUpper: [input ? 1 : Infinity, ...new Array(n).fill(Infinity)],
    rows,
  });

  const result: ModelResult = { spec, form: 'envelopment', dmus: {} };
  try {
    order.forEach((dmu, count) => {
      if (control.shouldStop?.()) throw new DOMException('Run cancelled', 'AbortError');
      outCols.forEach((c, r) => {
        if (input) lp.setRowBounds(r, value(dmu, c), Infinity);
        else lp.setCoefficient(r, 0, -value(dmu, c));
      });
      inCols.forEach((c, k) => {
        const r = outCols.length + k;
        if (input) lp.setCoefficient(r, 0, value(dmu, c));
        else lp.setRowBounds(r, -value(dmu, c), Infinity);
      });
      const sol = lp.solve();
      const entry: DmuResult = { status: sol.status };
      if (sol.status === 'optimal') {
        const obj = sol.objective;
        // pyDEA's process_obj_var
        entry.efficiency = normalizeScore(
          input ? (obj > 1 && obj <= 1 + ZERO_TOLERANCE ? 1 : obj) : obj === 0 ? Infinity : 1 / obj,
        );
        entry.lambdas = {};
        for (let j = 0; j < n; j++) {
          const v = sol.colValue[lambdaCol[j]!]!;
          if (Math.abs(v) > ZERO_TOLERANCE) entry.lambdas[data.dmus[j]!] = v;
        }
        // pyDEA's process_dual_value: output orientation negates the duals
        const dual = (r: number) => {
          const d = sol.rowDual[r]!;
          return input || d === 0 ? d : -d;
        };
        entry.inputDuals = Object.fromEntries(spec.inputs.map((c, k) => [c, dual(outCols.length + k)]));
        entry.outputDuals = Object.fromEntries(spec.outputs.map((c, r) => [c, dual(r)]));
        if (vrsRow >= 0) entry.vrsDual = sol.rowDual[vrsRow]!;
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
