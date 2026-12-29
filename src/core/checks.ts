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
  // the largest value of each category (at least 1, so the check is never
  // looser than measuring the weight on its own), for measuring a weight's sign
  const largest = data.categories.map((_, c) => data.values.reduce((m, row) => Math.max(m, Math.abs(row[c]!)), 1));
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
    // a weight's sign, measured by its largest term in a DMU's row: with
    // large data a tiny negative weight can carry much of the normalisation
    u.forEach((x, k) => report(name, `weight sign of ${spec.outputs[k]}`, -x * largest[outCols[k]!]!, 0));
    v.forEach((x, k) => report(name, `weight sign of ${spec.inputs[k]}`, -x * largest[inCols[k]!]!, 0));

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

/** What checkMultiplierWeights needs to know about the model. */
export interface MultiplierCheckModel {
  orientation: 'input' | 'output';
  returnsToScale: 'CRS' | 'VRS' | 'NIRS' | 'NDRS';
  inputs: readonly string[];
  outputs: readonly string[];
  nonDiscretionary: ReadonlySet<string>;
  weaklyDisposable: ReadonlySet<string>;
  /** Absolute (weight) and virtual (weight * value of the DMU) bounds by category. */
  absBounds: readonly CategoryBound[];
  virtualBounds: readonly CategoryBound[];
  /** Bounds on weight(numerator) / weight(denominator). */
  priceRatioBounds: readonly RatioBound[];
  /** MULTIPLIER_MODEL_TOLERANCE: lower bound of the weights. */
  tolerance: number;
}

export interface CategoryBound {
  category: string;
  lower: number | null;
  upper: number | null;
}

export interface RatioBound {
  numerator: string;
  denominator: string;
  lower: number | null;
  upper: number | null;
}

/** The result of one DMU of a multiplier model, as runDea reports it. */
export interface MultiplierCheckResult {
  efficiency: number;
  inputDuals: Readonly<Record<string, number>>;
  outputDuals: Readonly<Record<string, number>>;
  vrsDual?: number;
  /** Duals of the DMU rows (pyDEA's lambdas) by DMU name. */
  lambdas: Readonly<Record<string, number>>;
}

/**
 * Checks the weights of one DMU of a multiplier model with every option
 * pyDEA's multiplier LP has (returns to scale, non-discretionary and weakly
 * disposable categories, weight restrictions, super efficiency through the
 * reference set), computed from the model's definition rather than from the
 * LP webDEA builds:
 * - bounds: weights >= tolerance (>= 0 for non-discretionary weights on the
 *   orientation side, free for weakly disposable ones), the VRS variable's
 *   sign for NIRS and NDRS;
 * - every DMU j of the reference set on or below the hyperplane:
 *   sum_r u_r y_rj - sum_i v_i x_ij + s w <= 0 (s = +1 input, -1 output);
 * - the normalisation over the discretionary categories on the orientation
 *   side, and the weight restrictions;
 * - the objective (input: sum u y0 + w - sum_ND v x0; output: sum v x0 + w -
 *   sum_ND u y0, the inverse of the score) gives the reported score, which
 *   pyDEA sets to 1 for a DMU with a positive own lambda (within 1e-6);
 * - complementary slackness: a DMU with a positive lambda lies on the
 *   hyperplane.
 * With missing values (data.missing), an input that the DMU lacks is left out
 * (missing-inputs.ts): it counts as 0 for every DMU, and its weight is
 * fixed at 0. A DMU without an input that the DMU has is not in the reference
 * set, and restrictions on a category the DMU lacks are relaxed.
 * Since the scores match pyDEA's, weights that pass are an optimal solution
 * of pyDEA's LP. Violations are relative: divided by 1 + the sum of |terms|.
 */
export function checkMultiplierWeights(
  data: DeaData,
  model: MultiplierCheckModel,
  dmu: number,
  members: readonly number[],
  result: MultiplierCheckResult,
  options: CheckOptions = {},
): CheckIssue[] {
  const tol = options.tolerance ?? 1e-8;
  const input = model.orientation === 'input';
  const s = input ? 1 : -1;
  const name = data.dmus[dmu]!;
  const issues: CheckIssue[] = [];
  const report = (check: string, value: number, size: number) => {
    const violation = value / (1 + size);
    if (!(violation <= tol)) issues.push({ dmu: name, check, violation });
  };
  const missing = new Set((data.missing ?? []).map(([j, c]) => JSON.stringify([j, c])));
  const lacks = (j: number, c: string) => missing.size > 0 && missing.has(JSON.stringify([j, c]));
  const canBePeer = (j: number) => !model.inputs.some((c) => lacks(j, c) && !lacks(dmu, c));
  const referenceSet = members.filter(canBePeer);
  const x = (j: number, c: string) =>
    model.inputs.includes(c) && lacks(dmu, c) ? 0 : data.values[j]![columnOf(data, c)]!;
  const relaxed = (...categories: string[]) => categories.some((c) => lacks(dmu, c));
  const v = new Map(model.inputs.map((c) => [c, result.inputDuals[c] ?? Number.NaN]));
  const u = new Map(model.outputs.map((c) => [c, result.outputDuals[c] ?? Number.NaN]));
  const weight = (c: string) => v.get(c) ?? u.get(c) ?? Number.NaN;
  const w = model.returnsToScale === 'CRS' ? 0 : (result.vrsDual ?? Number.NaN);
  const sideCategories = input ? model.inputs : model.outputs;

  // bounds, measured by the weight's largest term in a row of the reference
  // set: with large data a tiny violation can carry much of a row
  for (const [c, value] of [...v, ...u]) {
    if (model.weaklyDisposable.has(c)) {
      report(`weight of ${c} is a number`, Number.isFinite(value) ? 0 : Infinity, 0);
    } else {
      const leftOut = model.inputs.includes(c) && lacks(dmu, c);
      const lower = leftOut || (model.nonDiscretionary.has(c) && sideCategories.includes(c)) ? 0 : model.tolerance;
      const scale = Math.max(1, ...referenceSet.map((j) => Math.abs(x(j, c))));
      report(`weight bound of ${c}`, (lower - value) * scale, Math.abs(lower) * scale);
      if (leftOut) report(`weight of ${c}, which the DMU lacks, is 0`, value, 0);
    }
  }
  if (model.returnsToScale === 'NIRS' || model.returnsToScale === 'NDRS') {
    // NIRS: s w <= 0, NDRS: s w >= 0
    report('VRS variable sign', (model.returnsToScale === 'NIRS' ? 1 : -1) * s * w, 0);
  }

  // DMU rows
  const plane = (j: number) => {
    let value = s * w;
    let size = Math.abs(w);
    for (const [c, ur] of u) {
      value += ur * x(j, c);
      size += Math.abs(ur * x(j, c));
    }
    for (const [c, vi] of v) {
      value -= vi * x(j, c);
      size += Math.abs(vi * x(j, c));
    }
    return { value, size };
  };
  for (const j of referenceSet) {
    const { value, size } = plane(j);
    report(`row of ${data.dmus[j]}`, value, size);
  }

  // normalisation
  let norm = 0;
  let normSize = 0;
  for (const c of sideCategories) {
    if (model.nonDiscretionary.has(c)) continue;
    norm += weight(c) * x(dmu, c);
    normSize += Math.abs(weight(c) * x(dmu, c));
  }
  report('normalisation', Math.abs(norm - 1), normSize);

  // weight restrictions
  const bounded = (check: string, value: number, b: { lower: number | null; upper: number | null }) => {
    if (b.lower !== null) report(`${check} >= ${b.lower}`, b.lower - value, Math.abs(value));
    if (b.upper !== null) report(`${check} <= ${b.upper}`, value - b.upper, Math.abs(value));
  };
  for (const b of model.absBounds) if (!relaxed(b.category)) bounded(`absolute ${b.category}`, weight(b.category), b);
  for (const b of model.virtualBounds) if (!relaxed(b.category)) bounded(`virtual ${b.category}`, weight(b.category) * x(dmu, b.category), b);
  for (const b of model.priceRatioBounds) {
    if (relaxed(b.numerator, b.denominator)) continue;
    const nom = weight(b.numerator);
    const den = weight(b.denominator);
    const size = Math.abs(nom) + Math.abs(den);
    if (b.lower !== null) report(`ratio ${b.numerator}/${b.denominator} >= ${b.lower}`, b.lower * den - nom, size * Math.max(1, b.lower));
    if (b.upper !== null) report(`ratio ${b.numerator}/${b.denominator} <= ${b.upper}`, nom - b.upper * den, size * Math.max(1, b.upper));
  }

  // objective and score
  let objective = w;
  let objectiveSize = Math.abs(w);
  for (const c of input ? model.outputs : model.inputs) {
    objective += weight(c) * x(dmu, c);
    objectiveSize += Math.abs(weight(c) * x(dmu, c));
  }
  for (const c of sideCategories) {
    if (!model.nonDiscretionary.has(c)) continue;
    objective -= weight(c) * x(dmu, c);
    objectiveSize += Math.abs(weight(c) * x(dmu, c));
  }
  const raw = input ? objective : 1 / objective;
  const ownLambda = result.lambdas[name] ?? 0;
  const roundedToOne = result.efficiency === 1 && (ownLambda > 0 || raw > 1) && Math.abs(raw - 1) <= 1e-6;
  if (!roundedToOne) {
    const target = input ? result.efficiency : 1 / result.efficiency;
    report('objective', Math.abs(objective - target), objectiveSize);
  }

  // complementary slackness
  const index = new Map(data.dmus.map((d, j) => [d, j]));
  for (const [peer, lambda] of Object.entries(result.lambdas)) {
    const j = index.get(peer);
    if (j === undefined) {
      report(`lambda of unknown DMU ${peer}`, Infinity, 0);
      continue;
    }
    if (!canBePeer(j)) report(`lambda of ${peer}, which lacks an input of the DMU`, Math.abs(lambda), 0);
    report(`lambda sign of ${peer}`, -lambda, 0);
    const { value, size } = plane(j);
    report(`complementary slackness: ${peer}`, Math.abs(lambda * value), Math.abs(lambda) * size);
  }
  return issues;
}
