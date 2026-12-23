import { DeaError } from './params.ts';
import type { ReturnsToScale } from './params.ts';

/** Input data of a DEA run: one row of values per DMU, one column per category. */
export interface DeaData {
  /** DMU names, in file order. */
  dmus: string[];
  /** Category names, in file order. */
  categories: string[];
  /** values[d][c] is the value of category c for DMU d. */
  values: number[][];
  /**
   * The (DMU index, category) pairs whose value is missing and stands in
   * `values` as a dummy value (missing-values.ts), in the order of the data.
   */
  missing?: readonly (readonly [dmu: number, category: string])[];
}

/** Data given to a run: a missing value is null, or absent at the end of a short row. */
export interface SourceData {
  dmus: string[];
  categories: string[];
  values: (number | null)[][];
}

export type Orientation = 'input' | 'output';

export interface RadialModelSpec {
  orientation: Orientation;
  returnsToScale: ReturnsToScale;
  /** Input categories, in the order their LP rows are created. */
  inputs: string[];
  /** Output categories, in the order their LP rows are created. */
  outputs: string[];
}

/**
 * DMU indices in the order of pyDEA's DMU codes. pyDEA creates the lambda
 * variables in name order and solves the DMUs in sorted code order. Both
 * orders can decide which of several optimal solutions HiGHS returns, so
 * webDEA follows them.
 *
 * pyDEA's InputData.add_coefficient generates a new code for every value it
 * reads (dict.setdefault evaluates its default each time), so the DMU in
 * file position d gets the code dmu_{d * K + 1}, where K is the number of
 * categories in the file (used or not): dmu_1, dmu_5, dmu_9, ... for K = 4.
 * Sorted as strings: dmu_1, dmu_13, dmu_17, dmu_21, ..., dmu_5, dmu_53, ...
 */
export function pyDeaCodeOrder(count: number, categoriesInFile: number): number[] {
  const codes = Array.from({ length: count }, (_, i) => ({ i, code: `dmu_${i * categoriesInFile + 1}` }));
  codes.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  return codes.map((c) => c.i);
}

/** Characters that PuLP replaces by '_' in variable names (pyDEA's _ILLEGAL_NAME_CHARS). */
const ILLEGAL_NAME_CHARS = /[-+[\] >/]/g;

/** pyDEA's in_name_order: sorts names in the order of the PuLP variable names made from them. */
export function inNameOrder(names: readonly string[]): string[] {
  const key = (s: string) => s.replace(ILLEGAL_NAME_CHARS, '_');
  // Python compares strings by code point; so does this comparison for
  // characters outside the surrogate range
  return [...names].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

/** Throws if two DMUs share a name; results are keyed by DMU name (pyDEA refuses such data too). */
export function checkUniqueDmuNames(data: Pick<DeaData, 'dmus'>, message?: string): void {
  const seen = new Set<string>();
  for (const name of data.dmus) {
    if (seen.has(name)) throw new DeaError(message ?? `Some DMUs have the same name: ${name}`);
    seen.add(name);
  }
}

export function columnOf(data: DeaData, category: string): number {
  const index = data.categories.indexOf(category);
  if (index < 0) throw new Error(`Unknown category: ${category}`);
  return index;
}

/** Per-DMU result of a radial model. */
export interface DmuResult {
  /** The LP's status, or 'negativeScore' (an optimal LP whose value is not a valid score, see DmuStatus in models.ts). */
  status: import('../solver/lp.ts').LpStatus | 'negativeScore';
  efficiency?: number;
  /** Non-zero lambdas (|value| > 1e-10) by DMU name; envelopment form only. */
  lambdas?: Record<string, number>;
  /** Input weights (multiplier form) or duals of input rows (envelopment form). */
  inputDuals?: Record<string, number>;
  /** Output weights (multiplier form) or duals of output rows (envelopment form). */
  outputDuals?: Record<string, number>;
  /** Dual of the convexity row (envelopment) or the free VRS variable (multiplier). */
  vrsDual?: number;
}

export interface ModelResult {
  spec: RadialModelSpec;
  form: 'envelopment' | 'multiplier';
  /** Results by DMU name. */
  dmus: Record<string, DmuResult>;
}

/** Called after each DMU; return or throw to stop. */
export interface RunControl {
  onProgress?: (done: number, total: number) => void;
  /** Checked between DMUs; when true the run stops with an AbortError. */
  shouldStop?: () => boolean;
}

/** pyDEA's ZERO_TOLERANCE, used when collecting lambdas. */
export const ZERO_TOLERANCE = 1e-10;

/** pyDEA's SCORE_ROUNDOFF_TOLERANCE (pyDEA/core/data_processing/solution.py). */
export const SCORE_ROUNDOFF_TOLERANCE = 1e-7;

/**
 * Normalises solver roundoff at the boundaries of [0, 1], as pyDEA's
 * Solution.add_efficiency_score does: scores within 1e-7 of 1 become 1, and
 * scores in [-1e-7, 0) become 0.
 */
export function normalizeScore(score: number): number {
  if (Math.abs(score - 1) <= SCORE_ROUNDOFF_TOLERANCE) return 1;
  if (score >= -SCORE_ROUNDOFF_TOLERANCE && score < 0) return 0;
  return score;
}
