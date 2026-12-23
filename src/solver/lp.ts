/**
 * A linear program that is solved many times with small edits in between,
 * as DEA solves one LP per DMU. Mirrors pyDEA's solve path
 * (pyDEA/core/utils/dea_utils.py: solve_lp, _DEASolver, is_certified_optimal):
 *
 * - HiGHS options: simplex, random_seed 0 (pyDEA's _FIXED_HIGHS_OPTIONS).
 * - Maximisation problems are passed to HiGHS as minimisation of the negated
 *   objective, and row duals are flipped back, so duals have one sign
 *   convention whatever the sense.
 * - The HiGHS model is kept between solves and edited in place, so each solve
 *   starts from the last basis (pyDEA's LP_REUSE = 'hot'). A solution of an
 *   edited model is accepted only if it is optimal and passes
 *   certificateMeasures(); otherwise the LP is rebuilt and solved from scratch.
 * - If HiGHS ends with status "unknown", the LP is solved again from scratch
 *   with primal simplex.
 *
 * The model is built with the same calls, in the same order, as PuLP 4 makes
 * through highspy (addCols without entries, then addRows in row-wise form), so
 * that HiGHS sees the same model and returns the same optimal vertex.
 */
import type { Highs } from './highs.ts';

type Model = ReturnType<Highs['createModel']>;

export type LpStatus =
  | 'optimal'
  | 'infeasible'
  | 'unbounded'
  | 'infeasibleOrUnbounded'
  | 'unknown'
  | 'error';

export type Sense = 'minimize' | 'maximize';

/** One row: lower <= sum(values[k] * x[cols[k]]) <= upper. */
export interface RowInput {
  lower: number;
  upper: number;
  cols: number[];
  values: number[];
}

export interface LpInput {
  sense: Sense;
  cost: number[];
  colLower: number[];
  colUpper: number[];
  rows: RowInput[];
}

export interface LpSolution {
  status: LpStatus;
  /** Objective value in the LP's own sense, computed from the column values. */
  objective: number;
  colValue: Float64Array;
  /** Row duals; for a maximisation problem the sign is flipped back (as pyDEA does). */
  rowDual: Float64Array;
  /** True if the solution came from the edited (hot-started) model. */
  reused: boolean;
}

export type HighsOptions = Record<string, string | number | boolean>;

/** HiGHS options set for every DEA LP (pyDEA's _FIXED_HIGHS_OPTIONS). */
export const FIXED_OPTIONS = { solver: 'simplex', random_seed: 0 } as const;
/** Options of the second solve after status "unknown" (pyDEA's PRIMAL_SIMPLEX_OPTIONS). */
export const PRIMAL_SIMPLEX_OPTIONS = { simplex_strategy: 4 } as const;
/** Relative tolerance of the optimality certificate (pyDEA's CERTIFICATE_TOLERANCE). */
export const CERTIFICATE_TOLERANCE = 1e-9;

const STRICT_TOLERANCES = { primal_feasibility_tolerance: 1e-10, dual_feasibility_tolerance: 1e-10 };
/**
 * HiGHS options tried, in this order, when an optimal solution of a fresh
 * build fails the certificate (pyDEA's STRICT_SOLVER_OPTIONS). HiGHS checks
 * feasibility on the scaled and presolved problem with absolute tolerances,
 * so with data of very different magnitudes a solution can pass there and
 * not be optimal (pyDEA fork issue 13). Each set adds to the previous one.
 */
export const STRICT_SOLVER_OPTIONS: readonly Readonly<HighsOptions>[] = [
  STRICT_TOLERANCES,
  { ...STRICT_TOLERANCES, presolve: 'off' },
  { ...STRICT_TOLERANCES, presolve: 'off', simplex_scale_strategy: 0 },
];


const STATUS_BY_CODE: Record<number, LpStatus> = {
  7: 'optimal',
  8: 'infeasible',
  9: 'infeasibleOrUnbounded',
  10: 'unbounded',
  15: 'unknown',
};

/**
 * HiGHS refused to add a model's columns or rows, or to change a
 * coefficient: PuLP raises "HiGHS: cannot add the {what}, check for very
 * large coefficients". HiGHS rejects matrix values of 1e15 or more and
 * bounds of 1e20 or more (taken as infinite) where they make no sense;
 * highs-js also rejects NaN.
 */
export class LpBuildError extends Error {
  readonly what: 'variables' | 'constraints';
  constructor(what: 'variables' | 'constraints', options?: ErrorOptions) {
    super(`HiGHS: cannot add the ${what}, check for very large coefficients`, options);
    this.name = 'LpBuildError';
    this.what = what;
  }
}

/** A highs-js error for a native status -1 or an input highs-js validates (HighsError and its subclasses, except use after dispose). */
function isNativeFailure(error: unknown): boolean {
  if (!(error instanceof Error) || error.name === 'HighsDisposedError') return false;
  return (error as { status?: unknown }).status === -1;
}

function addOrFail(what: 'variables' | 'constraints', add: () => unknown): void {
  try {
    add();
  } catch (error) {
    if (isNativeFailure(error)) throw new LpBuildError(what, { cause: error });
    throw error;
  }
}

export class ReusableLp {
  private readonly highs: Highs;
  private readonly sense: Sense;
  /** Objective as HiGHS sees it (negated for maximisation). */
  private readonly minCost: Float64Array;
  private readonly colLower: Float64Array;
  private readonly colUpper: Float64Array;
  private readonly rowLower: Float64Array;
  private readonly rowUpper: Float64Array;
  /** Row-wise entries, kept to rebuild the model and to check certificates. */
  private readonly rowEntries: Map<number, number>[];
  private model: Model | undefined;
  private solvedOnce = false;
  /** Edited entries, keyed by row * numCols + col; the last edit of an entry wins. */
  private pendingCoefficients = new Map<number, number>();
  private pendingRowBounds = new Set<number>();
  private pendingColBounds = new Set<number>();
  private pendingCosts = new Set<number>();
  /** The whole objective was replaced since the last solve (PuLP's objective_replaced). */
  private objectiveReplaced = false;
  /** Counts of hot solves and of rejected hot solutions, for diagnostics. */
  readonly counts = { solves: 0, reused: 0, rejected: 0, primalRetries: 0, strictSolves: 0, uncertified: 0 };
  /** False if the last solution failed the certificate even after the strict solves (pyDEA's pydea_certified). */
  certified = true;

  private readonly extraOptions: HighsOptions;

  constructor(highs: Highs, lp: LpInput, extraOptions: HighsOptions = {}) {
    this.highs = highs;
    this.extraOptions = extraOptions;
    this.sense = lp.sense;
    const sign = lp.sense === 'maximize' ? -1 : 1;
    // -0 for a negated zero, as Python gives for -objective
    this.minCost = Float64Array.from(lp.cost, (c) => sign * c);
    this.colLower = Float64Array.from(lp.colLower);
    this.colUpper = Float64Array.from(lp.colUpper);
    this.rowLower = Float64Array.from(lp.rows, (r) => r.lower);
    this.rowUpper = Float64Array.from(lp.rows, (r) => r.upper);
    this.rowEntries = lp.rows.map((r) => {
      const entries = new Map<number, number>();
      r.cols.forEach((col, k) => entries.set(col, (entries.get(col) ?? 0) + r.values[k]!));
      return entries;
    });
  }

  get numCols(): number {
    return this.minCost.length;
  }

  get numRows(): number {
    return this.rowLower.length;
  }

  /**
   * Edits are passed on to HiGHS even when they change nothing, as PuLP does:
   * any change call can alter the solver state HiGHS keeps, and so which
   * optimal solution the next solve returns.
   */
  setCoefficient(row: number, col: number, value: number): void {
    const entries = this.rowEntries[row]!;
    if (value === 0) entries.delete(col);
    else entries.set(col, value);
    this.pendingCoefficients.set(row * this.numCols + col, value);
  }

  setRowBounds(row: number, lower: number, upper: number): void {
    this.rowLower[row] = lower;
    this.rowUpper[row] = upper;
    this.pendingRowBounds.add(row);
  }

  setColBounds(col: number, lower: number, upper: number): void {
    this.colLower[col] = lower;
    this.colUpper[col] = upper;
    this.pendingColBounds.add(col);
  }

  setCost(col: number, cost: number): void {
    this.minCost[col] = this.sense === 'maximize' ? -cost : cost;
    this.pendingCosts.add(col);
  }

  /**
   * Replaces the whole objective (PuLP's lp.objective = expression): the next
   * resolve sets the objective offset and the cost of every column.
   */
  replaceObjective(cost: ArrayLike<number>): void {
    const sign = this.sense === 'maximize' ? -1 : 1;
    for (let j = 0; j < this.numCols; j++) this.minCost[j] = sign * (cost[j] ?? 0);
    this.objectiveReplaced = true;
  }

  /** Solves the LP, reusing the HiGHS model and basis of the last solve when possible. */
  solve(): LpSolution {
    this.counts.solves++;
    let reused = false;
    let status: LpStatus;
    if (this.model && this.solvedOnce) {
      this.applyPendingChanges(this.model);
      status = this.run(this.model);
      reused = true;
      this.counts.reused++;
      if (status !== 'optimal' || !this.isCertifiedOptimal(this.model)) {
        this.counts.rejected++;
        reused = false;
        status = this.rebuildAndRun(this.extraOptions);
      }
    } else {
      status = this.rebuildAndRun(this.extraOptions);
    }
    this.certified = true;
    if (!reused && status === 'optimal' && !this.isCertifiedOptimal(this.model!)) {
      const strict = this.solveStrictly();
      // as in pyDEA's solve_lp, a strict path that ends 'unknown' gets the primal simplex retry
      if (strict !== 'unknown') return strict;
      status = 'unknown';
    }
    if (status === 'unknown') {
      const options = { ...this.extraOptions, ...PRIMAL_SIMPLEX_OPTIONS };
      this.counts.primalRetries++;
      // like pyDEA, the primal simplex solve uses a separate model; the next
      // solve rebuilds the default one
      const primal = this.buildModel(options);
      try {
        status = this.run(primal);
        const result = this.readSolution(primal, status, false);
        this.disposeModel();
        return result;
      } finally {
        primal.dispose();
      }
    }
    return this.readSolution(this.model!, status, reused);
  }

  /**
   * pyDEA's _solve_strictly: an optimal solution of a fresh build that fails
   * the certificate is solved again with each of STRICT_SOLVER_OPTIONS (added
   * to this LP's options) until one passes. If none does, the last optimal
   * solution is kept and `certified` is false. Each solve uses a model of its
   * own, as PuLP builds a new model for another solver; the next solve
   * rebuilds the default one. Returns 'unknown', and keeps nothing, if the
   * last solve ends with that status.
   */
  private solveStrictly(): LpSolution | 'unknown' {
    this.counts.strictSolves++;
    let optimalOptions: HighsOptions = this.extraOptions;
    let status: LpStatus = 'optimal';
    let model: Model | undefined;
    const runWith = (options: HighsOptions) => {
      model?.dispose();
      model = undefined;
      model = this.buildModel(options);
      return this.run(model);
    };
    try {
      for (const strict of STRICT_SOLVER_OPTIONS) {
        const options = { ...this.extraOptions, ...strict };
        status = runWith(options);
        if (status === 'optimal') {
          if (this.isCertifiedOptimal(model!)) return this.keepStrict(model!, status);
          optimalOptions = options;
        }
      }
      // never report an LP that has an optimal solution as failed: solve it
      // again with the last options that gave one
      let own = false;
      if (status !== 'optimal') {
        status = runWith(optimalOptions);
        own = optimalOptions === this.extraOptions;
      }
      this.counts.uncertified++;
      this.certified = false;
      if (status === 'unknown') return status;
      if (own) {
        // solved with this LP's own options, as a fresh build: PuLP can
        // update this model at the next solve
        this.disposeModel();
        this.model = model;
        model = undefined;
        this.solvedOnce = true;
        return this.readSolution(this.model!, status, false);
      }
      return this.keepStrict(model!, status);
    } finally {
      model?.dispose();
    }
  }

  /** A solution of a model with other options: the next solve rebuilds the default model. */
  private keepStrict(model: Model, status: LpStatus): LpSolution {
    const result = this.readSolution(model, status, false);
    this.disposeModel();
    return result;
  }

  /** Measures checked before a hot-started solution is accepted (see isCertifiedOptimal). */
  certificateMeasures(): { primal: number; dual: number; gap: number } | undefined {
    return this.model ? measures(this, this.model) : undefined;
  }

  dispose(): void {
    this.disposeModel();
  }

  [Symbol.dispose](): void {
    this.dispose();
  }

  // --- internals -----------------------------------------------------------

  /** @internal data for certificate checks */
  get data() {
    return {
      cost: this.minCost,
      colLower: this.colLower,
      colUpper: this.colUpper,
      rowLower: this.rowLower,
      rowUpper: this.rowUpper,
      rowEntries: this.rowEntries,
    };
  }

  private isCertifiedOptimal(model: Model): boolean {
    const m = measures(this, model);
    return m !== undefined && Math.max(m.primal, m.dual, m.gap) <= CERTIFICATE_TOLERANCE;
  }

  private disposeModel(): void {
    this.model?.dispose();
    this.model = undefined;
    this.solvedOnce = false;
  }

  private rebuildAndRun(options: HighsOptions): LpStatus {
    this.disposeModel();
    this.model = this.buildModel(options);
    const status = this.run(this.model);
    this.solvedOnce = true;
    return status;
  }

  private buildModel(options: HighsOptions): Model {
    const model = this.highs.createModel();
    try {
      model.options.set({ output_flag: false, ...FIXED_OPTIONS, ...options });
      const n = this.numCols;
      const empty = new Int32Array(0);
      addOrFail('variables', () => model.addCols({
        cost: this.minCost,
        lower: this.colLower,
        upper: this.colUpper,
        matrix: {
          format: 'csc',
          numRows: 0,
          numCols: n,
          starts: new Int32Array(n + 1),
          indices: empty,
          values: new Float64Array(0),
        },
      }));
      model.changeObjectiveOffset(0); // as PuLP's buildSolverModel
      const starts = new Int32Array(this.numRows + 1);
      const indices: number[] = [];
      const values: number[] = [];
      this.rowEntries.forEach((entries, row) => {
        starts[row] = indices.length;
        for (const [col, value] of entries) {
          if (value !== 0) {
            indices.push(col);
            values.push(value);
          }
        }
      });
      starts[this.numRows] = indices.length;
      addOrFail('constraints', () => model.addRows({
        lower: this.rowLower,
        upper: this.rowUpper,
        matrix: {
          format: 'csr',
          numRows: this.numRows,
          numCols: n,
          starts,
          indices: Int32Array.from(indices),
          values: Float64Array.from(values),
        },
      }));
    } catch (error) {
      model.dispose();
      throw error;
    }
    this.clearPending();
    return model;
  }

  /**
   * Applies edits with the calls PuLP 4's applyChanges makes, in its order:
   * sense, coefficients, row bounds, column bounds, then offset and costs. A maximisation
   * problem is solved as minimisation of the negated objective, as pyDEA's
   * _DEASolver does; it restores the sense and objective after each solve,
   * so PuLP reports a changed sense and a replaced objective on every resolve.
   */
  private applyPendingChanges(model: Model): void {
    const flipped = this.sense === 'maximize';
    if (flipped) model.changeObjectiveSense(this.highs.constants.objectiveSense.minimize);
    // PuLP changes the entries in (row, column) order
    const n = this.numCols;
    for (const key of [...this.pendingCoefficients.keys()].sort((a, b) => a - b)) {
      const value = this.pendingCoefficients.get(key)!;
      addOrFail('constraints', () => model.changeCoefficient(Math.floor(key / n), key % n, value));
    }
    if (this.pendingRowBounds.size) {
      const rows = [...this.pendingRowBounds].sort((a, b) => a - b);
      model.changeRowsBounds(
        { kind: 'set', indices: Int32Array.from(rows) },
        Float64Array.from(rows, (r) => this.rowLower[r]!),
        Float64Array.from(rows, (r) => this.rowUpper[r]!),
      );
    }
    if (this.pendingColBounds.size) {
      const changed = [...this.pendingColBounds].sort((a, b) => a - b);
      model.changeColsBounds(
        { kind: 'set', indices: Int32Array.from(changed) },
        Float64Array.from(changed, (c) => this.colLower[c]!),
        Float64Array.from(changed, (c) => this.colUpper[c]!),
      );
    }
    let cols: number[];
    if (flipped || this.objectiveReplaced) {
      model.changeObjectiveOffset(0);
      cols = Array.from({ length: this.numCols }, (_, j) => j);
    } else {
      cols = [...this.pendingCosts].sort((a, b) => a - b);
    }
    if (cols.length) {
      model.changeColsCost(
        { kind: 'set', indices: Int32Array.from(cols) },
        Float64Array.from(cols, (c) => this.minCost[c]!),
      );
    }
    this.clearPending();
  }

  private clearPending(): void {
    this.pendingCoefficients.clear();
    this.pendingRowBounds.clear();
    this.pendingColBounds.clear();
    this.pendingCosts.clear();
    this.objectiveReplaced = false;
  }

  /** A run that HiGHS fails (native status -1) is a solver error, as PuLP reports it (pyDEA: "Not solved: solver error"). */
  private run(model: Model): LpStatus {
    try {
      model.run();
    } catch (error) {
      if (isNativeFailure(error)) return 'error';
      throw error;
    }
    return STATUS_BY_CODE[model.getModelStatus()] ?? 'error';
  }

  private readSolution(model: Model, status: LpStatus, reused: boolean): LpSolution {
    if (status !== 'optimal') {
      // HiGHS has no valid solution to return (getSolution throws for some statuses)
      return {
        status,
        objective: Number.NaN,
        colValue: new Float64Array(this.numCols).fill(Number.NaN),
        rowDual: new Float64Array(this.numRows).fill(Number.NaN),
        reused,
      };
    }
    const solution = model.getSolution();
    const rowDual = Float64Array.from(solution.rowDual);
    if (this.sense === 'maximize') for (let i = 0; i < rowDual.length; i++) rowDual[i] = -rowDual[i]!;
    const sign = this.sense === 'maximize' ? -1 : 1;
    let objective = 0;
    for (let j = 0; j < this.numCols; j++) {
      const c = this.minCost[j]!;
      if (c !== 0) objective += sign * c * solution.colValue[j]!;
    }
    return { status, objective, colValue: Float64Array.from(solution.colValue), rowDual, reused };
  }
}

/**
 * Checks the last HiGHS solution independently of the solver: the primal values
 * must satisfy the rows and bounds, the duals must be feasible for the dual LP,
 * and the primal and dual objective values must agree. Row activities and
 * reduced costs are recomputed from the model's matrix. Violations and the gap
 * are measured relative to 1 plus the magnitude of the terms they are made of.
 * A port of pyDEA's dea_utils.certificate_measures.
 */
function measures(lp: ReusableLp, model: Model): { primal: number; dual: number; gap: number } | undefined {
  const { cost, colLower, colUpper, rowLower, rowUpper, rowEntries } = lp.data;
  let sol;
  try {
    sol = model.getSolution();
  } catch {
    return undefined;
  }
  const x = sol.colValue;
  const y = sol.rowDual;
  if (x.length !== cost.length || y.length !== rowLower.length) return undefined;
  const nCol = cost.length;
  const reduced = Float64Array.from(cost);
  const colSize = Float64Array.from(cost, (c) => 1 + Math.abs(c));
  let primal = 0;
  rowEntries.forEach((entries, i) => {
    let activity = 0;
    let size = 1;
    for (const [j, a] of entries) {
      const term = a * x[j]!;
      activity += term;
      size += Math.abs(term);
      const dualTerm = a * y[i]!;
      reduced[j]! -= dualTerm;
      colSize[j]! += Math.abs(dualTerm);
    }
    primal = Math.max(primal, Math.max(rowLower[i]! - activity, activity - rowUpper[i]!) / size);
  });
  for (let j = 0; j < nCol; j++) {
    primal = Math.max(primal, Math.max(colLower[j]! - x[j]!, x[j]! - colUpper[j]!) / (1 + Math.abs(x[j]!)));
  }
  let dual = 0;
  let primalObj = 0;
  let primalAbs = 0;
  let dualObj = 0;
  let dualAbs = 0;
  // a row dual of the wrong sign changes the reduced cost of each column in
  // the row by its coefficient times the dual, so the change is measured
  // against the column's size, as reduced costs are: in pyDEA fork issue 13
  // a dual of -3e-9 on a row with coefficients up to 5e6 left a score 5.5e-4
  // too high, though |y| / (1 + |y|) looked negligible
  const wrongSignEffect = new Float64Array(nCol);
  for (let i = 0; i < rowLower.length; i++) {
    const bound = y[i]! > 0 ? rowLower[i]! : rowUpper[i]!;
    if (!Number.isFinite(bound)) {
      const wrong = Math.abs(y[i]!);
      dual = Math.max(dual, wrong / (1 + wrong));
      for (const [j, a] of rowEntries[i]!) wrongSignEffect[j]! += Math.abs(a) * wrong;
    } else {
      dualObj += y[i]! * bound;
      dualAbs += Math.abs(y[i]! * bound);
    }
  }
  for (let j = 0; j < nCol; j++) dual = Math.max(dual, wrongSignEffect[j]! / colSize[j]!);
  for (let j = 0; j < nCol; j++) {
    const d = reduced[j]!;
    const bound = d > 0 ? colLower[j]! : colUpper[j]!;
    if (!Number.isFinite(bound)) {
      dual = Math.max(dual, Math.abs(d) / colSize[j]!);
    } else {
      dualObj += d * bound;
      dualAbs += Math.abs(d * bound);
    }
    primalObj += cost[j]! * x[j]!;
    primalAbs += Math.abs(cost[j]! * x[j]!);
  }
  if ([primal, dual].some(Number.isNaN)) return { primal: Infinity, dual: Infinity, gap: Infinity };
  const gap = Math.abs(primalObj - dualObj) / (1 + primalAbs + dualAbs);
  return { primal, dual, gap };
}
