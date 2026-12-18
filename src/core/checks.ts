/**
 * Solver-independent validity checks of radial DEA results. Weights and
 * lambdas of degenerate LPs are not unique, so they are judged by these
 * checks rather than compared with pyDEA's values.
 *
 * In pyDEA's sign conventions, for both forms, the weights (u for outputs,
 * v for inputs, w for VRS) must satisfy, for every DMU j:
 *   sum_r u_r y_rj - sum_i v_i x_ij + s w <= 0,   u, v >= 0,
 * where s = +1 for input orientation and -1 for output orientation.
 * Input orientation:  sum_i v_i x_i0 = 1, efficiency = sum_r u_r y_r0 + w.
 * Output orientation: sum_r u_r y_r0 = 1, 1/efficiency = sum_i v_i x_i0 + w.
 * For the envelopment form, u, v and w are the row duals. There, the
 * lambdas must also be feasible: input orientation
 *   sum_j lambda_j y_rj >= y_r0,  sum_j lambda_j x_ij <= E x_i0,
 * output orientation
 *   sum_j lambda_j y_rj >= y_r0 / E,  sum_j lambda_j x_ij <= x_i0,
 * (VRS: sum_j lambda_j = 1), and complementary slackness holds: a DMU with
 * lambda_j > 0 lies on the hyperplane given by the weights.
 */
import { columnOf } from './data.ts';
import type { DeaData, ModelResult } from './data.ts';

export interface CheckOptions {
  /** Relative tolerance; violations are divided by 1 + the sum of |terms|. */
  tolerance?: number;
}

export interface CheckIssue {
  dmu: string;
  check: string;
  violation: number;
}

/** Returns the checks that fail (an empty list if the result is valid). */
export function checkRadialResult(data: DeaData, result: ModelResult, options: CheckOptions = {}): CheckIssue[] {
  const tol = options.tolerance ?? 1e-8;
  const { spec } = result;
  const input = spec.orientation === 'input';
  const s = input ? 1 : -1;
  const outCols = spec.outputs.map((c) => columnOf(data, c));
  const inCols = spec.inputs.map((c) => columnOf(data, c));
  const index = new Map(data.dmus.map((d, i) => [d, i]));
  const issues: CheckIssue[] = [];
  const report = (dmu: string, check: string, value: number, size: number) => {
    const violation = value / (1 + size);
    if (!(violation <= tol)) issues.push({ dmu, check, violation });
  };

  for (const [name, r] of Object.entries(result.dmus)) {
    if (r.status !== 'optimal' || r.efficiency === undefined) continue;
    const d0 = index.get(name)!;
    const E = r.efficiency;
    const u = spec.outputs.map((c) => r.outputDuals?.[c] ?? Number.NaN);
    const v = spec.inputs.map((c) => r.inputDuals?.[c] ?? Number.NaN);
    const w = spec.returnsToScale === 'VRS' ? (r.vrsDual ?? Number.NaN) : 0;
    [...u, ...v].forEach((x) => report(name, 'weight sign', -x, 0));

    // weights: every DMU on or below the hyperplane
    const plane = (j: number) => {
      let value = s * w;
      let size = Math.abs(w);
      outCols.forEach((c, k) => ((value += u[k]! * data.values[j]![c]!), (size += Math.abs(u[k]! * data.values[j]![c]!))));
      inCols.forEach((c, k) => ((value -= v[k]! * data.values[j]![c]!), (size += Math.abs(v[k]! * data.values[j]![c]!))));
      return { value, size };
    };
    data.dmus.forEach((_, j) => {
      const { value, size } = plane(j);
      report(name, `weights: row of ${data.dmus[j]}`, value, size);
    });

    // normalisation and objective
    const vx = inCols.reduce((a, c, k) => a + v[k]! * data.values[d0]![c]!, 0);
    const uy = outCols.reduce((a, c, k) => a + u[k]! * data.values[d0]![c]!, 0);
    if (result.form === 'multiplier') {
      if (input) {
        report(name, 'normalisation', Math.abs(vx - 1), vx);
        report(name, 'objective', Math.abs(uy + w - E), Math.abs(uy) + Math.abs(w));
      } else {
        report(name, 'normalisation', Math.abs(uy - 1), uy);
        report(name, 'objective', Math.abs(vx + w - 1 / E), Math.abs(vx) + Math.abs(w));
      }
      continue;
    }

    // envelopment: duals give the score (strong duality). With theta <= 1
    // (input) or phi >= 1 (output) the bound can carry the dual instead of
    // the normalisation when the DMU is efficient.
    if (input) {
      if (E < 1 - 1e-9) {
        report(name, 'dual normalisation', Math.abs(vx - 1), vx);
        report(name, 'dual objective', Math.abs(uy + w - E), Math.abs(uy) + Math.abs(w));
      } else report(name, 'dual objective', uy + w - 1, Math.abs(uy) + Math.abs(w));
    } else if (E < 1 - 1e-9) {
      report(name, 'dual normalisation', Math.abs(uy - 1), uy);
      report(name, 'dual objective', Math.abs(vx + w - 1 / E), Math.abs(vx) + Math.abs(w));
    } else report(name, 'dual objective', uy - (vx + w), Math.abs(vx) + Math.abs(w));

    const lambdas = Object.entries(r.lambdas ?? {}).map(([d, l]) => [index.get(d)!, l] as const);
    lambdas.forEach(([, l]) => report(name, 'lambda sign', -l, 0));
    outCols.forEach((c, k) => {
      const target = input ? data.values[d0]![c]! : data.values[d0]![c]! / E;
      const sum = lambdas.reduce((a, [j, l]) => a + l * data.values[j]![c]!, 0);
      report(name, `lambdas: output ${spec.outputs[k]}`, target - sum, Math.abs(target) + Math.abs(sum));
    });
    inCols.forEach((c, k) => {
      const limit = input ? E * data.values[d0]![c]! : data.values[d0]![c]!;
      const sum = lambdas.reduce((a, [j, l]) => a + l * data.values[j]![c]!, 0);
      report(name, `lambdas: input ${spec.inputs[k]}`, sum - limit, Math.abs(limit) + Math.abs(sum));
    });
    if (spec.returnsToScale === 'VRS') {
      const total = lambdas.reduce((a, [, l]) => a + l, 0);
      report(name, 'lambdas: convexity', Math.abs(total - 1), total);
    }
    // complementary slackness: peers lie on the hyperplane
    for (const [j, l] of lambdas) {
      const { value, size } = plane(j);
      report(name, `complementary slackness: ${data.dmus[j]}`, Math.abs(l * value), l * size);
    }
  }
  return issues;
}
