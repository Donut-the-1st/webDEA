/**
 * pyDEA's DEA models, ported on top of LpProblem so that each LP has the same
 * columns, rows and edits as pyDEA's (see src/solver/problem.ts).
 *
 * pyDEA builds a model as a stack of decorators (model_factory.py); here one
 * builder per form does the work of the whole stack, in the order the stack
 * does it:
 *
 * - envelopment (envelopment_model_base.py, envelopment_model.py,
 *   envelopment_model_decorators.py): base model with weakly disposable rows,
 *   non-discretionary categories, VRS/NIRS/NDRS, absolute, virtual and price
 *   ratio weight restrictions;
 * - multiplier (multiplier_model_base.py, multiplier_model.py,
 *   multiplier_model_decorators.py): base model, weakly disposable and
 *   non-discretionary categories, VRS/NIRS/NDRS, weight restrictions, and the
 *   solution check of multiplier_solution_check.py;
 * - SBM (sbm_model.py).
 *
 * runModel then adds what pyDEA's run-level decorators do: super efficiency
 * (super_efficiency_model.py), two phase (maximize_slacks.py) and the
 * categorical variable (categorical_dmus.py).
 *
 * Each LP uses the data divided by the scales it is created with, and its
 * weights are converted back when they are read (see scaling.ts).
 *
 * DMUs are identified by their index in the data. Wherever pyDEA iterates
 * its DMU-code set, webDEA uses pyDEA's sorted code order (pyDeaCodeOrder);
 * pyDEA sorts by code where the order matters, and elsewhere its set order
 * follows Python's string hashing.
 */
import type { LpStatus } from '../solver/lp.ts';
import { LpProblem } from '../solver/problem.ts';
import type { Constraint, Variable } from '../solver/problem.ts';
import type { Highs } from '../solver/highs.ts';
import { inNameOrder, pyDeaCodeOrder, SCORE_ROUNDOFF_TOLERANCE, ZERO_TOLERANCE } from './data.ts';
import type { DeaData } from './data.ts';
import { MissingInputs } from './missing-inputs.ts';
import {
  certifiedDualBound,
  checkPrimal,
  isSolutionConsistent,
  restoreSolution,
  saveSolution,
  selectBoundedSolution,
  STRICT_SOLVER_OPTIONS,
} from './multiplier-check.ts';
import { DeaError, pyRepr } from './params.ts';
import type { ReturnsToScale } from './params.ts';
import { formatFloat, formatG } from './pyformat.ts';
import { isSet } from './restrictions.ts';
import type { Bound } from './restrictions.ts';
import { columnScales, dataSizes, dmuScales, modelValues, scaleOf, scaleSpec, sizesDifferGreatly, weightInUserUnits } from './scaling.ts';
import type { Scales } from './scaling.ts';

export type Form = 'env' | 'multi' | 'sbm';
export type ModelOrientation = 'input' | 'output' | 'non';

/** One model: one form, orientation and returns to scale, with its options. */
export interface ModelSpec {
  form: Form;
  orientation: ModelOrientation;
  rts: ReturnsToScale;
  /** Input categories, in the order pyDEA iterates them (its set order). */
  inputs: string[];
  /** Output categories, in the order pyDEA iterates them. */
  outputs: string[];
  nonDiscretionary: ReadonlySet<string>;
  weaklyDisposable: ReadonlySet<string>;
  absBounds: Bound[];
  virtualBounds: Bound[];
  /** A ratio can have several, see furtherRatioBounds. */
  priceRatioBounds: Bound[];
  superEfficiency: boolean;
  twoPhase: boolean;
  categorical: string | null;
  /** MULTIPLIER_MODEL_TOLERANCE: lower bound of the multiplier weights, in the user's units. */
  tolerance: number;
}

/** The data with pyDEA's DMU codes, shared by the models of a run. */
export interface DeaContext {
  highs: Highs;
  data: DeaData;
  columns: Map<string, number>;
  /** pyDEA's DMU code of each DMU (dmu_{d*K+1}). */
  codes: string[];
  /** All DMU indices in sorted code order. */
  codeOrder: number[];
  /** position[d]: place of DMU d in codeOrder. */
  position: Int32Array;
  /** pyDEA's InputData.is_missing: a dummy value stands for the DMU's value of the category. */
  isMissing(dmu: number, category: string): boolean;
}

export function createContext(highs: Highs, data: DeaData): DeaContext {
  const columns = new Map<string, number>();
  data.categories.forEach((c, i) => columns.set(c, i));
  const k = data.categories.length;
  const codes = data.dmus.map((_, d) => `dmu_${d * k + 1}`);
  const codeOrder = pyDeaCodeOrder(data.dmus.length, k);
  const position = new Int32Array(data.dmus.length);
  codeOrder.forEach((d, p) => (position[d] = p));
  const missing = new Map<string, Set<number>>();
  for (const [d, category] of data.missing ?? []) {
    const dmus = missing.get(category);
    if (dmus) dmus.add(d);
    else missing.set(category, new Set([d]));
  }
  const isMissing = missing.size ? (dmu: number, category: string) => missing.get(category)?.has(dmu) ?? false : () => false;
  return { highs, data, columns, codes, codeOrder, position, isMissing };
}

/**
 * A DMU's status: the LP's status, or pyDEA's LP_STATUS_NEGATIVE_SCORE
 * ('negativeScore'): the LP is optimal but its value is negative, which is not
 * an efficiency score (VRS with weight restrictions that allow free
 * production, Podinovski and Bouzdine-Chameeva 2013).
 */
export type DmuStatus = LpStatus | 'notSolved' | 'negativeScore';

/** Per-DMU solution, as pyDEA's Solution holds it. */
export interface DmuSolution {
  status: DmuStatus;
  efficiency?: number;
  /** Non-zero lambdas by DMU index. */
  lambdas?: Map<number, number>;
  inputDuals?: Record<string, number>;
  outputDuals?: Record<string, number>;
  vrsDual?: number;
  warnings?: string[];
}

/** pyDEA's Solution / SolutionWithVRS / SolutionWithSuperEfficiency. */
export interface ModelSolution {
  superEfficiency: boolean;
  /** The returns to scale label of a SolutionWithVRS, or null. */
  vrsLabel: ReturnsToScale | null;
  dmus: Map<number, DmuSolution>;
}

export interface ModelRun {
  first: ModelSolution;
  /** Two phase only: the second-phase solution. */
  second?: ModelSolution;
}

export interface RunControl {
  /** Called after each DMU's LP. */
  onDmuSolved?: () => void;
  /** Checked before each DMU; when true the run stops with an AbortError. */
  shouldStop?: () => boolean;
}

/** pyDEA's dea_utils.is_efficient. */
export function isEfficientScore(score: number, ownLambda: number): boolean {
  return score === 1 || ownLambda > ZERO_TOLERANCE || score > 1;
}

/** pyDEA's Solution.is_efficient (and SolutionWithSuperEfficiency's). */
export function isEfficient(solution: ModelSolution, dmu: number): boolean {
  const s = solution.dmus.get(dmu);
  if (solution.superEfficiency) return s?.efficiency !== undefined && s.efficiency >= 1;
  if (!s || s.status !== 'optimal' || s.efficiency === undefined) return false;
  return isEfficientScore(s.efficiency, s.lambdas?.get(dmu) ?? 0);
}

function newSolution(spec: ModelSpec): ModelSolution {
  return {
    superEfficiency: spec.superEfficiency && spec.form !== 'sbm',
    vrsLabel: spec.rts === 'CRS' ? null : spec.rts,
    dmus: new Map(),
  };
}

function entry(solution: ModelSolution, dmu: number): DmuSolution {
  let s = solution.dmus.get(dmu);
  if (!s) solution.dmus.set(dmu, (s = { status: 'notSolved' }));
  return s;
}

/** pyDEA's Solution._snap_roundoff: solver roundoff at 0 and 1 removed. */
function snapRoundoff(score: number): number {
  if (Math.abs(score - 1) <= SCORE_ROUNDOFF_TOLERANCE) return 1;
  if (score >= -SCORE_ROUNDOFF_TOLERANCE && score < 0) return 0;
  return score;
}

/**
 * pyDEA's Solution.add_efficiency_score_if_valid: a negative score gives the
 * DMU the status 'negativeScore' and a warning with the LP's value instead.
 * Returns false then, and nothing else of the DMU is stored.
 */
function addEfficiencyScoreIfValid(solution: ModelSolution, s: DmuSolution, score: number): boolean {
  if (snapRoundoff(score) >= 0) {
    addEfficiencyScore(solution, s, score);
    return true;
  }
  s.status = 'negativeScore';
  addWarning(
    s,
    `the optimal value of the LP is ${formatG(score, 6)}, which is not a valid efficiency score: the weight restrictions are ` +
      'inconsistent with the data (they let outputs be produced from no inputs) and need reviewing',
  );
  return false;
}

/** pyDEA's Solution.add_efficiency_score: roundoff at 0 and 1, then the range check. */
function addEfficiencyScore(solution: ModelSolution, s: DmuSolution, score: number): void {
  score = snapRoundoff(score);
  if (solution.superEfficiency) {
    if (score < 0) throw new DeaError('Efficiency score must be >= 0');
  } else if (score < 0 || score > 1) throw new DeaError('Efficiency score must be within [0, 1]');
  s.efficiency = score;
}

function addWarning(s: DmuSolution, message: string): void {
  (s.warnings ??= []).push(message);
}

/** process_obj_var of pyDEA's InputOrientedModel / OutputOrientedModel. */
function processObjective(orientation: ModelOrientation, value: number): number {
  if (orientation === 'input') return value > 1 && value <= 1 + ZERO_TOLERANCE ? 1 : value;
  return value === 0 ? Infinity : 1 / value;
}

/** process_dual_value: output orientation negates non-zero duals. */
function processDual(orientation: ModelOrientation, value: number): number {
  return orientation === 'output' && value !== 0 ? -value : value;
}

/** An LP built for a set of DMUs, solved once per DMU. */
interface BuiltLp {
  problem: LpProblem;
  /** _update_lp: sets the coefficients of the given DMU. */
  update(dmu: number): void;
  /** _fill_solution: reads the last solve into the solution. */
  fill(dmu: number, solution: ModelSolution): void;
  /** Two phase: the phase-two LP after an optimal phase-one solve. */
  phaseTwo?(dmu: number): { problem: LpProblem; lambdas: Map<number, Variable> };
}

// --- envelopment ------------------------------------------------------------

function createEnvelopmentLp(ctx: DeaContext, spec: ModelSpec, members: readonly number[], scales: Scales, first: number): BuiltLp {
  const { data } = ctx;
  const input = spec.orientation === 'input';
  const { value, ownValue, minusOwnValue } = modelValues(ctx, scales);
  const isNdInput = (c: string) => input && spec.nonDiscretionary.has(c);
  const isNdOutput = (c: string) => !input && spec.nonDiscretionary.has(c);
  const p = new LpProblem(ctx.highs, `Envelopment_model_${spec.orientation}_oriented`, input ? 'minimize' : 'maximize');
  // bound generators: super efficiency lifts the bound at 1
  const objVar = input
    ? p.addVariable('Variable_in_objective_function', 0, spec.superEfficiency ? null : 1)
    : p.addVariable('Variable_in_objective_function', spec.superEfficiency ? 0 : 1, null);
  p.setObjective([[objVar, 1]]);
  const lambdas = new Map<number, Variable>();
  for (const dmu of members) lambdas.set(dmu, p.addVariable(`lambda_${ctx.codes[dmu]}`, 0, null));
  const rowOf = new Map<string, Constraint>();
  const sense = (c: string) => (spec.weaklyDisposable.has(c) ? 'EQ' : 'GE') as 'EQ' | 'GE';
  spec.outputs.forEach((c, k) => {
    const terms: [Variable, number][] = [];
    const radial = !input && !isNdOutput(c);
    if (radial) terms.push([objVar, minusOwnValue(first, c)]);
    for (const dmu of members) terms.push([lambdas.get(dmu)!, value(dmu, c)]);
    rowOf.set(c, p.addConstraint(`constraint_output_${k}`, terms, sense(c), radial ? 0 : ownValue(first, c)));
  });
  spec.inputs.forEach((c, k) => {
    const terms: [Variable, number][] = [];
    const radial = input && !isNdInput(c);
    if (radial) terms.push([objVar, ownValue(first, c)]);
    for (const dmu of members) terms.push([lambdas.get(dmu)!, -value(dmu, c)]);
    rowOf.set(c, p.addConstraint(`constraint_input_${k}`, terms, sense(c), radial ? 0 : minusOwnValue(first, c)));
  });
  let vrsRow: Constraint | undefined;
  if (spec.rts !== 'CRS') {
    const terms = members.map((dmu) => [lambdas.get(dmu)!, 1] as const);
    vrsRow = p.addConstraint('VRS_constraint', terms, spec.rts === 'NIRS' ? 'LE' : spec.rts === 'NDRS' ? 'GE' : 'EQ', 1);
  }
  const categoryRow = (bound: Bound): [string, Constraint] => {
    if (bound.key.kind !== 'category') throw new DeaError(pyRepr(`(${bound.key.numerator}, ${bound.key.denominator})`));
    const row = rowOf.get(bound.key.category);
    if (!row) throw new DeaError(pyRepr(bound.key.category));
    return [bound.key.category, row];
  };
  // absolute and virtual weight restrictions: one variable per bound. The
  // variables are the duals of the multiplier form's bounds on w (absolute)
  // or on x * w (virtual, x the DMU's value), so their coefficient in the
  // category's row is 1 or x, set for each DMU, and their objective
  // coefficient the bound (EnvelopmentModelWithAbsoluteWeightRestrictions)
  const multiplier = input ? 1 : -1;
  const restrictionVars: { variable: Variable; row: Constraint; category: string; bound: number; virtual: boolean }[] = [];
  // a restriction on a category the DMU has no value for is relaxed (pyDEA's
  // is_restriction_relaxed): its variable gets no coefficients
  const restrictionCoefficient = (dmu: number, r: { category: string; virtual: boolean }) =>
    ctx.isMissing(dmu, r.category) ? 0 : r.virtual ? ownValue(dmu, r.category) : 1;
  const restrictionCost = (dmu: number, r: { category: string; bound: number }) => (ctx.isMissing(dmu, r.category) ? 0 : multiplier * r.bound);
  const addRestrictions = (bounds: Bound[], prefix: 'abs' | 'virtual') => {
    if (!bounds.length) return;
    p.setBounds(objVar, null, null);
    const virtual = prefix === 'virtual';
    for (const bound of bounds) {
      const [c, row] = categoryRow(bound);
      if (isSet(bound.lower)) {
        const v = p.addVariable(pulp(`${prefix}_category_${c}_lb`), null, 0);
        const r = { variable: v, row, category: c, bound: bound.lower, virtual };
        p.setCoefficient(row, v, restrictionCoefficient(first, r));
        p.addToObjective(v, restrictionCost(first, r));
        restrictionVars.push(r);
      }
      if (isSet(bound.upper)) {
        const v = p.addVariable(pulp(`${prefix}_category_${c}_ub`), 0, null);
        const r = { variable: v, row, category: c, bound: bound.upper, virtual };
        p.setCoefficient(row, v, restrictionCoefficient(first, r));
        p.addToObjective(v, restrictionCost(first, r));
        restrictionVars.push(r);
      }
    }
  };
  addRestrictions(spec.absBounds, 'abs');
  addRestrictions(spec.virtualBounds, 'virtual');
  /** The coefficients of each price ratio restriction's variable, in its two rows. */
  const ratioVars: { variable: Variable; categories: [string, string]; entries: [Constraint, number][] }[] = [];
  // free, as for the other restrictions: a value below 0 means there is no valid score
  if (spec.priceRatioBounds.length) p.setBounds(objVar, null, null);
  for (const bound of spec.priceRatioBounds) {
    if (bound.key.kind !== 'ratio') throw new DeaError(pyRepr(bound.key.category));
    const { numerator, denominator } = bound.key;
    const nominator = rowOf.get(numerator);
    const denominatorRow = rowOf.get(denominator);
    if (!nominator) throw new DeaError(pyRepr(numerator));
    if (!denominatorRow) throw new DeaError(pyRepr(denominator));
    if (isSet(bound.lower)) {
      const v = p.addVariable(pulp(`price_ratio_category_${numerator}_${denominator}_lb`), 0, null);
      p.addToConstraint(nominator, v, -1);
      p.addToConstraint(denominatorRow, v, bound.lower);
      ratioVars.push({ variable: v, categories: [numerator, denominator], entries: [[nominator, -1], [denominatorRow, bound.lower]] });
    }
    if (isSet(bound.upper)) {
      const v = p.addVariable(pulp(`price_ratio_category_${numerator}_${denominator}_ub`), 0, null);
      p.addToConstraint(nominator, v, 1);
      p.addToConstraint(denominatorRow, v, -bound.upper);
      ratioVars.push({ variable: v, categories: [numerator, denominator], entries: [[nominator, 1], [denominatorRow, -bound.upper]] });
    }
  }

  const missingInputs = new MissingInputs(ctx, spec.inputs, p);
  const strongInputs = spec.inputs.filter((c) => !spec.weaklyDisposable.has(c) && !spec.nonDiscretionary.has(c));
  const strongOutputs = spec.outputs.filter((c) => !spec.weaklyDisposable.has(c) && !spec.nonDiscretionary.has(c));

  return {
    problem: p,
    update(dmu) {
      for (const c of spec.outputs) {
        const row = rowOf.get(c)!;
        if (input || isNdOutput(c)) p.setRhs(row, ownValue(dmu, c));
        else p.setCoefficient(row, objVar, minusOwnValue(dmu, c));
      }
      for (const c of spec.inputs) {
        const row = rowOf.get(c)!;
        if (input && !isNdInput(c)) p.setCoefficient(row, objVar, ownValue(dmu, c));
        else p.setRhs(row, minusOwnValue(dmu, c));
      }
      missingInputs.updateEnvelopment(dmu, lambdas, rowOf);
      for (const r of restrictionVars) {
        p.setCoefficient(r.row, r.variable, restrictionCoefficient(dmu, r));
        p.setObjectiveCoefficient(r.variable, restrictionCost(dmu, r));
      }
      if (data.missing?.length) {
        for (const r of ratioVars) {
          const relaxed = r.categories.some((c) => ctx.isMissing(dmu, c));
          for (const [row, coefficient] of r.entries) p.setCoefficient(row, r.variable, relaxed ? 0 : coefficient);
        }
      }
    },
    fill(dmu, solution) {
      const s = entry(solution, dmu);
      s.status = p.status;
      if (p.status !== 'optimal') {
        addVirtualRestrictionWarnings(ctx, spec, dmu, s, members);
        return;
      }
      // a negative score (VRS with inconsistent weight restrictions) gives the
      // DMU its own status; nothing else of it is stored
      if (!addEfficiencyScoreIfValid(solution, s, processObjective(spec.orientation, p.objectiveValue()!))) {
        // pyDEA explains virtual restrictions for every status but optimal
        addVirtualRestrictionWarnings(ctx, spec, dmu, s, members);
        return;
      }
      const lambdaValues = new Map<number, number>();
      for (const [d, v] of lambdas) if (v.value !== undefined && Math.abs(v.value) > ZERO_TOLERANCE) lambdaValues.set(d, v.value);
      s.lambdas = lambdaValues;
      s.inputDuals = Object.fromEntries(spec.inputs.map((c) => [c, weightInUserUnits(scales, c, processDual(spec.orientation, rowOf.get(c)!.pi!))]));
      s.outputDuals = Object.fromEntries(spec.outputs.map((c) => [c, weightInUserUnits(scales, c, processDual(spec.orientation, rowOf.get(c)!.pi!))]));
      if (vrsRow) s.vrsDual = vrsRow.pi!;
    },
    phaseTwo(dmu) {
      // maximize_slacks.py: _create_phase_two_lp
      const q = p.copy();
      const inputSlacks = q.addVariables('input_slack', strongInputs, 0, null);
      const outputSlacks = q.addVariables('output_slack', strongOutputs, 0, null);
      q.sense = 'maximize';
      // each slack counts as many times as the scale of its category, so that
      // the sum of slacks in the user's units is maximised. Where scales are
      // more than about a million times apart, slacks in the smallest ones
      // count more (see SMALLEST_SLACK_SHARE)
      const slacks = [...inputSlacks, ...outputSlacks];
      // the slack of a category the DMU has no value for has no meaning, and
      // the scale of such a category must not change the other shares
      const maximised = slacks.filter(([c]) => !ctx.isMissing(dmu, c));
      const largest = maximised.length ? Math.max(...maximised.map(([c]) => scaleOf(scales, c))) : 1;
      const shareOf = (c: string) => Math.max(scaleOf(scales, c) / largest, SMALLEST_SLACK_SHARE);
      const smallest = maximised.length ? Math.min(...maximised.map(([c]) => shareOf(c))) : 1;
      q.setObjective(maximised.map(([c, v]) => [v, shareOf(c) / smallest] as const));
      for (const [c, slack] of slacks) {
        const row = q.constraints[rowOf.get(c)!.id]!;
        q.addToConstraint(row, slack, -1);
        q.setSense(row, 'EQ');
      }
      const objValue = objVar.value!;
      const band = PHASE_ONE_OBJECTIVE_TOLERANCE * Math.max(1, Math.abs(objValue));
      const objCopy = q.variables[objVar.id]!;
      q.addConstraint('phase_one_objective_lower', [[objCopy, 1]], 'GE', objValue - band);
      q.addConstraint('phase_one_objective_upper', [[objCopy, 1]], 'LE', objValue + band);
      return { problem: q, lambdas: new Map([...lambdas].map(([d, v]) => [d, q.variables[v.id]!])) };
    },
  };
}

/**
 * pyDEA's NEGLIGIBLE_VALUE_RATIO: a value at or below this fraction of the
 * largest absolute value of its category is taken as 0 when explaining
 * results (HiGHS drops matrix entries of 1e-9 or less).
 */
export const NEGLIGIBLE_VALUE_RATIO = 1e-9;

/**
 * pyDEA's is_negligible_value: the DMU's value is 0, or at most
 * NEGLIGIBLE_VALUE_RATIO times the largest absolute value of the category
 * among the DMUs of the model (`members`, pyDEA's input_data.DMU_codes, which
 * peel the onion shrinks tier by tier) and the DMU itself (not a member of
 * its super efficiency model). Dummy values of missing data are not data.
 */
export function isNegligibleValue(ctx: DeaContext, dmu: number, category: string, members: readonly number[]): boolean {
  const column = ctx.columns.get(category)!;
  const v = Math.abs(ctx.data.values[dmu]![column]!);
  if (v === 0) return true;
  let largest = v;
  for (const d of members) if (!ctx.isMissing(d, category)) largest = Math.max(largest, Math.abs(ctx.data.values[d]![column]!));
  return v <= NEGLIGIBLE_VALUE_RATIO * largest;
}

/**
 * pyDEA's add_virtual_restriction_warnings: a DMU with no optimal solution
 * under virtual weight restrictions is told which lower bound above 0 it
 * cannot meet because its value of the category is 0 (or negligible). The
 * restriction of a missing value is relaxed.
 */
function addVirtualRestrictionWarnings(ctx: DeaContext, spec: ModelSpec, dmu: number, s: DmuSolution, members: readonly number[]): void {
  for (const bound of spec.virtualBounds) {
    if (bound.key.kind !== 'category' || !isSet(bound.lower) || bound.lower <= 0) continue;
    const c = bound.key.category;
    if (!ctx.isMissing(dmu, c) && isNegligibleValue(ctx, dmu, c, members)) {
      addWarning(s, `Virtual weight restriction ${c} >= ${formatFloat(bound.lower)} cannot be met: the value of ${c} is 0 or close to 0 for this DMU`);
    }
  }
}

/** The error for an SBM coefficient 1 / value that is infinite because a DMU's value is too close to 0. */
export function sbmTinyValueMessage(category: string, dmu: string, value: number): string {
  return `SBM cannot be solved for DMU <${dmu}>: its value of category <${category}> is too close to 0 (${formatFloat(value)})`;
}

/** maximize_slacks.py: relative tolerance used to fix the phase-1 objective variable in phase 2. */
export const PHASE_ONE_OBJECTIVE_TOLERANCE = 1e-7;

/**
 * maximize_slacks.py: smallest objective coefficient of a slack in phase 2, as
 * a share of the largest. HiGHS fails on some LPs with coefficients of about
 * 1e8 or more, and takes a gain of up to 1e-7 as 0, so the smallest
 * coefficient is made 1 and this keeps the largest at 2 ** 20 or less.
 */
export const SMALLEST_SLACK_SHARE = 2 ** -20;

/** pyDEA's maximize_slacks.UNBOUNDED_SECOND_PHASE_NOTE, written on the Targets sheet for each DMU it applies to. */
export const UNBOUNDED_SECOND_PHASE_NOTE =
  'The second phase has no solution, because a slack can grow without ' +
  'limit. A price ratio restriction can cause this, for example if a bound ' +
  'of 0 gives a category a weight of 0. The scores of the first phase are ' +
  'not affected.';

// --- multiplier -------------------------------------------------------------

/** Maximum deviation from 1 of the score of a DMU whose own lambda is positive. */
export const EFFICIENCY_CONSISTENCY_TOLERANCE = 1e-6;

function createMultiplierLp(ctx: DeaContext, spec: ModelSpec, members: readonly number[], scales: Scales, first: number): BuiltLp {
  const { data } = ctx;
  const input = spec.orientation === 'input';
  const { value, ownValue, minusOwnValue } = modelValues(ctx, scales);
  const p = new LpProblem(ctx.highs, `Multiplier_model_${spec.orientation}_oriented`, input ? 'maximize' : 'minimize');
  const eta = p.addVariables('eta', inNameOrder(spec.inputs), 0, null);
  const mu = p.addVariables('mu', inNameOrder(spec.outputs), 0, null);
  // the tolerance is a lower bound in the user's units
  for (const vars of [eta, mu]) for (const [c, v] of vars) p.setBounds(v, spec.tolerance * scaleOf(scales, c), null);
  const objectiveTerms = (dmu: number) =>
    input
      ? spec.outputs.map((c) => [mu.get(c)!, ownValue(dmu, c)] as const)
      : spec.inputs.map((c) => [eta.get(c)!, ownValue(dmu, c)] as const);
  p.setObjective(objectiveTerms(first));
  const dmuRows = new Map<number, Constraint>();
  for (const dmu of members) {
    const terms = [
      ...spec.outputs.map((c) => [mu.get(c)!, value(dmu, c)] as const),
      ...spec.inputs.map((c) => [eta.get(c)!, -value(dmu, c)] as const),
    ];
    dmuRows.set(dmu, p.addConstraint(`DMU_constraint_${ctx.codes[dmu]}`, terms, 'LE', 0));
  }
  const equality = p.addConstraint(
    'equality_constraint',
    input ? spec.inputs.map((c) => [eta.get(c)!, ownValue(first, c)] as const) : spec.outputs.map((c) => [mu.get(c)!, ownValue(first, c)] as const),
    'EQ',
    1,
  );
  const missingInputs = new MissingInputs(ctx, spec.inputs, p);
  const relaxation = missingInputs.addRelaxationVariables(ctx.codes, dmuRows);
  // weakly disposable categories: free weights
  for (const vars of [eta, mu]) {
    for (const [c, v] of vars) if (spec.weaklyDisposable.has(c)) p.setBounds(v, null, v.upBound);
  }
  // non-discretionary categories (orientation side only)
  const sideVars = input ? eta : mu;
  const nd = spec.nonDiscretionary;
  if (nd.size) {
    for (const [c, v] of sideVars) if (nd.has(c)) p.addToObjective(v, minusOwnValue(first, c));
    for (const [c, v] of sideVars) if (nd.has(c) && !spec.weaklyDisposable.has(c)) p.setBounds(v, 0, v.upBound);
    for (const [c, v] of sideVars) if (nd.has(c)) p.removeFromConstraint(equality, v);
  }
  // VRS, NIRS, NDRS: a free (or sign-restricted) variable
  let vrsVar: Variable | undefined;
  if (spec.rts !== 'CRS') {
    const sign = input ? 1 : -1;
    let low: number | null = null;
    let up: number | null = null;
    if (spec.rts !== 'VRS') {
      // NIRS: sign * w <= 0; NDRS: sign * w >= 0
      if ((spec.rts === 'NIRS') === (sign === 1)) up = 0;
      else low = 0;
    }
    vrsVar = p.addVariable('VRS_variable', low, up);
    p.addToObjective(vrsVar, 1);
    for (const row of dmuRows.values()) p.addToConstraint(row, vrsVar, sign);
  }
  const weightOf = (category: string) => {
    const v = eta.get(category) ?? mu.get(category);
    if (!v) throw new DeaError(pyRepr(category));
    return v;
  };
  const addRestrictions = (bounds: Bound[], prefix: 'Absolute' | 'Virtual') => {
    const rows: { row: Constraint; variable: Variable; category: string; bound: number; virtual: boolean }[] = [];
    const virtual = prefix === 'Virtual';
    // rows are named by number, as in pyDEA: names made from categories can be equal
    for (const [count, bound] of bounds.entries()) {
      if (bound.key.kind !== 'category') throw new DeaError(pyRepr(`(${bound.key.numerator}, ${bound.key.denominator})`));
      const c = bound.key.category;
      const v = weightOf(c);
      const factor = virtual ? ownValue(first, c) : 1;
      if (isSet(bound.lower)) {
        const row = p.addConstraint(`${prefix}_lower_bound_constraint_${count}`, [[v, factor]], 'GE', bound.lower);
        rows.push({ row, variable: v, category: c, bound: bound.lower, virtual });
      }
      if (isSet(bound.upper)) {
        const row = p.addConstraint(`${prefix}_upper_bound_constraint_${count}`, [[v, factor]], 'LE', bound.upper);
        rows.push({ row, variable: v, category: c, bound: bound.upper, virtual });
      }
    }
    return rows;
  };
  const hasMissing = Boolean(data.missing?.length);
  const absRows = addRestrictions(spec.absBounds, 'Absolute');
  const virtualRows = addRestrictions(spec.virtualBounds, 'Virtual');
  // without missing values an absolute or price ratio restriction is the same for every DMU
  const dmuRestrictions = hasMissing ? [...absRows, ...virtualRows] : virtualRows;
  const ratioRows: { row: Constraint; numerator: string; denominator: string; bound: number }[] = [];
  for (const [count, bound] of spec.priceRatioBounds.entries()) {
    if (bound.key.kind !== 'ratio') throw new DeaError(pyRepr(bound.key.category));
    const { numerator, denominator } = bound.key;
    const nom = weightOf(numerator);
    const den = weightOf(denominator);
    if (isSet(bound.lower)) {
      const row = p.addConstraint(`Price_ratio_lower_bound_constraint_${count}`, [[nom, 1], [den, -bound.lower]], 'GE', 0);
      ratioRows.push({ row, numerator, denominator, bound: bound.lower });
    }
    if (isSet(bound.upper)) {
      const row = p.addConstraint(`Price_ratio_upper_bound_constraint_${count}`, [[nom, 1], [den, -bound.upper]], 'LE', 0);
      ratioRows.push({ row, numerator, denominator, bound: bound.upper });
    }
  }

  // _get_variable_scales: mean absolute scaled value of each category over the LP's DMUs
  const variableScales = new Map<number, number>();
  for (const [c, v] of [...eta, ...mu]) {
    const mean = members.reduce((a, d) => a + Math.abs(value(d, c)), 0) / members.length;
    variableScales.set(v.id, mean > 0 ? mean : 1);
  }
  const rawScore = (objValue: number | undefined) => {
    const obj = objValue ?? p.objectiveValue();
    return obj === undefined ? 0 : processObjective(spec.orientation, obj);
  };

  return {
    problem: p,
    update(dmu) {
      for (const [v, c] of objectiveTerms(dmu)) p.setObjectiveCoefficient(v, c);
      if (input) {
        for (const [c, v] of eta) if (!nd.has(c)) p.setCoefficient(equality, v, ownValue(dmu, c));
      } else {
        for (const [c, v] of mu) if (!nd.has(c)) p.setCoefficient(equality, v, ownValue(dmu, c));
      }
      for (const [c, v] of sideVars) if (nd.has(c)) p.setObjectiveCoefficient(v, minusOwnValue(dmu, c));
      missingInputs.updateMultiplier(dmu, eta, dmuRows, relaxation);
      // a restriction on a category the DMU has no value for is relaxed
      // (pyDEA's is_restriction_relaxed): its row becomes 0 >= 0 or 0 <= 0
      for (const r of dmuRestrictions) {
        const relaxed = ctx.isMissing(dmu, r.category);
        p.setCoefficient(r.row, r.variable, relaxed ? 0 : r.virtual ? ownValue(dmu, r.category) : 1);
        p.setRhs(r.row, relaxed ? 0 : r.bound);
      }
      if (hasMissing) {
        for (const r of ratioRows) {
          const relaxed = ctx.isMissing(dmu, r.numerator) || ctx.isMissing(dmu, r.denominator);
          p.setCoefficient(r.row, weightOf(r.numerator), relaxed ? 0 : 1);
          p.setCoefficient(r.row, weightOf(r.denominator), relaxed ? 0 : -r.bound);
        }
      }
    },
    fill(dmu, solution) {
      const s = entry(solution, dmu);
      if (p.status === 'optimal') resolveIfInaccurate(p);
      s.status = p.status;
      if (p.status !== 'optimal') {
        addVirtualRestrictionWarnings(ctx, spec, dmu, s, members);
        return;
      }
      // duals are read before ensureValidWeights, which may change the variable values
      const lambdaValues = new Map<number, number>();
      for (const [d, row] of dmuRows) {
        const pi = row.pi ?? 0;
        if (Math.abs(pi) > ZERO_TOLERANCE) lambdaValues.set(d, processDual(spec.orientation, pi));
      }
      const ownLambda = lambdaValues.get(dmu) ?? 0;
      const objValue = ensureValidWeights(p, s, variableScales);
      const raw = rawScore(objValue);
      const inRows = dmuRows.has(dmu);
      if (inRows) {
        const deviation = Math.abs(raw - 1);
        if ((ownLambda > ZERO_TOLERANCE && deviation > EFFICIENCY_CONSISTENCY_TOLERANCE) || raw > 1 + EFFICIENCY_CONSISTENCY_TOLERANCE) {
          addWarning(
            s,
            `efficiency score computed from the objective value (${formatFloat(raw)}) is inconsistent with the dual solution and was set to 1`,
          );
        }
      }
      // super efficiency: the DMU's own row is removed, so scores above 1 are
      // kept. A negative score (VRS with inconsistent weight restrictions)
      // gives the DMU its own status; nothing else of it is stored
      if (!addEfficiencyScoreIfValid(solution, s, inRows && isEfficientScore(raw, ownLambda) ? 1 : raw)) {
        // pyDEA explains virtual restrictions for every status but optimal
        addVirtualRestrictionWarnings(ctx, spec, dmu, s, members);
        return;
      }
      s.inputDuals = Object.fromEntries(spec.inputs.map((c) => [c, weightInUserUnits(scales, c, eta.get(c)!.value!)]));
      s.outputDuals = Object.fromEntries(spec.outputs.map((c) => [c, weightInUserUnits(scales, c, mu.get(c)!.value!)]));
      s.lambdas = lambdaValues;
      if (vrsVar) s.vrsDual = vrsVar.value!;
    },
  };
}

/** MultiplierModelBase._resolve_if_inaccurate: solve again with stricter options if the solution is inconsistent. */
function resolveIfInaccurate(p: LpProblem): void {
  if (isSolutionConsistent(p)) return;
  const original = saveSolution(p);
  for (const options of STRICT_SOLVER_OPTIONS) {
    if (p.solve(options) === 'optimal' && isSolutionConsistent(p)) return;
  }
  restoreSolution(p, original);
}

/**
 * MultiplierModelBase._ensure_valid_weights: checks the solution and selects
 * a bounded optimal one if the weights are unreliable. Returns the certified
 * objective value when it should be used instead of the weights' value.
 */
function ensureValidWeights(p: LpProblem, s: DmuSolution, variableScales: ReadonlyMap<number, number>): number | undefined {
  const { zStar, scale, ok } = certifiedDualBound(p);
  if (!ok) {
    const { ok: primalOk, info } = checkPrimal(p);
    addWarning(s, 'the dual solution returned by the solver failed verification, so lambda values may be unreliable');
    if (!primalOk) {
      addWarning(
        s,
        `weights returned by the solver are inconsistent (worst violation ${formatG(info.violation, 3)}, cancellation ratio ${formatG(info.cancellation, 3)})`,
      );
    }
    return undefined;
  }
  const { ok: primalOk, info } = checkPrimal(p, zStar);
  if (primalOk) return undefined;
  if (!selectBoundedSolution(p, zStar, scale, variableScales)) {
    addWarning(
      s,
      `weights returned by the solver are inconsistent (objective gap ${formatG(info.gap, 3)}, worst violation ${formatG(info.violation, 3)}, cancellation ratio ${formatG(info.cancellation, 3)}) and no consistent optimal solution could be selected`,
    );
  }
  return zStar;
}

// --- SBM ---------------------------------------------------------------------

/** sbm_model.py: values of t at or below this are taken as t = 0. */
export const T_ZERO_TOLERANCE = 1e-7;

function createSbmLp(ctx: DeaContext, spec: ModelSpec, members: readonly number[], scales: Scales): BuiltLp {
  const { data } = ctx;
  const { value, ownValue, minusOwnValue } = modelValues(ctx, scales);
  /** The value in the user's units, for messages. */
  const dataValue = (dmu: number, category: string) => data.values[dmu]![ctx.columns.get(category)!]!;
  const hasSlack = (c: string) => !spec.weaklyDisposable.has(c);
  const p = new LpProblem(ctx.highs, `SBM_model_${spec.orientation}_oriented`, 'minimize');
  const t = p.addVariable('t', 0, null);
  const lambdas = new Map<number, Variable>();
  for (const dmu of members) lambdas.set(dmu, p.addVariable(`lambda_${ctx.codes[dmu]}`, 0, null));
  const inputSlacks = p.addVariables('input_slack', inNameOrder(spec.inputs.filter(hasSlack)), 0, null);
  const outputSlacks = p.addVariables('output_slack', inNameOrder(spec.outputs.filter(hasSlack)), 0, null);
  // objective and normalisation coefficients of the slacks are set in update, they start at 0
  // the slacks' objective coefficients are set by update, in category order
  p.setObjective([[t, 1]]);
  const normalisation = p.addConstraint('normalisation', [[t, 1], ...[...outputSlacks.values()].map((v) => [v, 0] as const)], 'EQ', 1);
  const rowOf = new Map<string, Constraint>();
  spec.inputs.forEach((c, k) => {
    const terms: [Variable, number][] = members.map((d) => [lambdas.get(d)!, -value(d, c)]);
    terms.push([t, 0]);
    const slack = inputSlacks.get(c);
    if (slack) terms.push([slack, -1]);
    rowOf.set(c, p.addConstraint(`constraint_input_${k}`, terms, 'EQ', 0));
  });
  spec.outputs.forEach((c, k) => {
    const terms: [Variable, number][] = members.map((d) => [lambdas.get(d)!, value(d, c)]);
    terms.push([t, 0]);
    const slack = outputSlacks.get(c);
    if (slack) terms.push([slack, -1]);
    rowOf.set(c, p.addConstraint(`constraint_output_${k}`, terms, 'EQ', 0));
  });
  let vrsRow: Constraint | undefined;
  if (spec.rts !== 'CRS') {
    const terms: [Variable, number][] = members.map((d) => [lambdas.get(d)!, 1]);
    terms.push([t, -1]);
    vrsRow = p.addConstraint('VRS_constraint', terms, spec.rts === 'NIRS' ? 'LE' : spec.rts === 'NDRS' ? 'GE' : 'EQ', 0);
  }
  const missingInputs = new MissingInputs(ctx, spec.inputs, p);
  const zeroCategories = new Map<number, string[]>();
  const average = (dmu: number, categories: string[]) => {
    const averaged: string[] = [];
    const zero: string[] = [];
    for (const c of categories) {
      if (!hasSlack(c) || spec.nonDiscretionary.has(c)) continue;
      // the slack ratio of a dummy value does not count
      if (ctx.isMissing(dmu, c)) continue;
      // a value that acts as 0 in the LP is treated as zero (is_negligible_value)
      if (isNegligibleValue(ctx, dmu, c, members)) zero.push(c);
      else averaged.push(c);
    }
    return { averaged, zero };
  };
  // Negligible values are left out of the averages, so 1 / value can only be
  // infinite if every value of the category in this LP is far smaller than one
  // that is out of play (peel the onion, a categorical variable); the run then
  // stops with a clear message.
  const sbmCoefficient = (dmu: number, c: string, coefficient: number) => {
    if (!Number.isFinite(coefficient)) throw new DeaError(sbmTinyValueMessage(c, data.dmus[dmu]!, dataValue(dmu, c)));
    return coefficient;
  };

  return {
    problem: p,
    update(dmu) {
      for (const c of spec.inputs) p.setCoefficient(rowOf.get(c)!, t, ownValue(dmu, c));
      for (const c of spec.outputs) p.setCoefficient(rowOf.get(c)!, t, minusOwnValue(dmu, c));
      const zero: string[] = [];
      let { averaged: averagedInputs, zero: zeroInputs } = average(dmu, spec.inputs);
      if (spec.orientation !== 'output') zero.push(...zeroInputs);
      else averagedInputs = [];
      let { averaged: averagedOutputs, zero: zeroOutputs } = average(dmu, spec.outputs);
      if (spec.orientation !== 'input') zero.push(...zeroOutputs);
      else averagedOutputs = [];
      if (zero.length) zeroCategories.set(dmu, zero);
      else zeroCategories.delete(dmu);
      for (const c of spec.inputs) {
        const slack = inputSlacks.get(c);
        if (!slack) continue;
        p.setObjectiveCoefficient(slack, averagedInputs.includes(c) ? sbmCoefficient(dmu, c, -1 / (averagedInputs.length * ownValue(dmu, c))) : 0);
      }
      for (const c of spec.outputs) {
        const slack = outputSlacks.get(c);
        if (!slack) continue;
        p.setCoefficient(normalisation, slack, averagedOutputs.includes(c) ? sbmCoefficient(dmu, c, 1 / (averagedOutputs.length * ownValue(dmu, c))) : 0);
      }
      missingInputs.updateEnvelopment(dmu, lambdas, rowOf);
    },
    fill(dmu, solution) {
      const s = entry(solution, dmu);
      let status = p.status;
      let tValue: number | undefined;
      if (status === 'optimal') {
        tValue = t.value;
        if (tValue === undefined || tValue <= T_ZERO_TOLERANCE) {
          status = 'unbounded';
          addWarning(
            s,
            'SBM: the lambda variables and slacks of this DMU are unbounded (t = 0); its efficiency score tends to 0. ' +
              'This happens when a DMU with zero inputs and positive outputs is in the reference set',
          );
        }
      }
      s.status = status;
      if (status !== 'optimal') return;
      const lambdaValues = new Map<number, number>();
      for (const [d, v] of lambdas) {
        if (v.value !== undefined && Math.abs(v.value) > ZERO_TOLERANCE) lambdaValues.set(d, v.value / tValue!);
      }
      addEfficiencyScore(solution, s, p.objectiveValue()!);
      s.lambdas = lambdaValues;
      s.inputDuals = Object.fromEntries(spec.inputs.map((c) => [c, weightInUserUnits(scales, c, rowOf.get(c)!.pi!)]));
      s.outputDuals = Object.fromEntries(spec.outputs.map((c) => [c, weightInUserUnits(scales, c, rowOf.get(c)!.pi!)]));
      if (vrsRow) s.vrsDual = vrsRow.pi!;
      for (const c of zeroCategories.get(dmu) ?? []) {
        const x = dataValue(dmu, c);
        const description = x === 0 ? 'is zero' : `is close to 0 (${formatFloat(x)})`;
        addWarning(s, `SBM: ${c} ${description} and is left out of the average of slack ratios of this DMU`);
      }
    },
  };
}

// --- running a model --------------------------------------------------------

/**
 * Creates the LP of a model for data divided by the given scales (see
 * scaling.ts). It holds the values of the DMU `first` until update sets those
 * of the DMU to solve. (An SBM LP starts with 0 instead.)
 */
function createLp(ctx: DeaContext, spec: ModelSpec, members: readonly number[], scales: Scales, first: number): BuiltLp {
  const scaled = scaleSpec(spec, scales);
  if (spec.form === 'env') return createEnvelopmentLp(ctx, scaled, members, scales, first);
  if (spec.form === 'multi') return createMultiplierLp(ctx, scaled, members, scales, first);
  return createSbmLp(ctx, scaled, members, scales);
}

/** SupperEfficiencyModel._fill_solution_one_dmu: a single DMU is efficient without an LP. */
function fillOneDmu(spec: ModelSpec, solution: ModelSolution, dmu: number): void {
  const s = entry(solution, dmu);
  s.status = 'optimal';
  addEfficiencyScore(solution, s, 1);
  s.lambdas = new Map();
  s.inputDuals = Object.fromEntries(spec.inputs.map((c) => [c, 0]));
  s.outputDuals = Object.fromEntries(spec.outputs.map((c) => [c, 0]));
  if (solution.vrsLabel) s.vrsDual = 0;
}

/** Python's int() of a float: truncation toward zero. */
function pyInt(value: number): number {
  if (!Number.isFinite(value)) {
    throw new DeaError(Number.isNaN(value) ? 'cannot convert float NaN to integer' : 'cannot convert float infinity to integer');
  }
  return Math.trunc(value) + 0;
}

/**
 * Solves a model for the given DMUs (pyDEA's model.run() with the DMU-code
 * set holding these DMUs), in sorted code order. One LP is created and then
 * updated for each DMU, with the HiGHS model kept between DMUs. Super
 * efficiency creates an LP for each DMU, and so does data with DMUs of very
 * different sizes, with the DMU's own scales (see scaling.ts).
 */
export function runModel(ctx: DeaContext, spec: ModelSpec, dmus: readonly number[], control: RunControl = {}): ModelRun {
  const members = [...dmus].sort((a, b) => ctx.position[a]! - ctx.position[b]!);
  const first = newSolution(spec);
  const second = spec.twoPhase && spec.form === 'env' ? newSolution(spec) : undefined;
  const categories = [...spec.inputs, ...spec.outputs];
  const scales = columnScales(ctx, categories);
  const sizes = dataSizes(ctx, categories);
  const differGreatly = sizesDifferGreatly(sizes);

  const solveOne = (lp: BuiltLp, dmu: number) => {
    lp.update(dmu);
    lp.problem.solve(undefined, true);
    lp.fill(dmu, first);
    if (second) {
      // phase-1 status, score, lambdas and duals, then phase-2 status and lambdas
      lp.fill(dmu, second);
      // the status in the solution, not in the LP: an optimal phase-1 LP with
      // a negative score has no score to fix in phase 2
      if (entry(second, dmu).status === 'optimal') {
        const { problem, lambdas } = lp.phaseTwo!(dmu);
        try {
          const status = problem.solve();
          const s = entry(second, dmu);
          s.status = status;
          if (status === 'optimal') {
            const values = new Map<number, number>();
            for (const [d, v] of lambdas) if (v.value !== undefined && Math.abs(v.value) > ZERO_TOLERANCE) values.set(d, v.value);
            s.lambdas = values;
          } else if (spec.priceRatioBounds.length && (status === 'unbounded' || status === 'infeasibleOrUnbounded')) {
            // the solution of phase 1 is feasible in phase 2. A DMU with outputs but no inputs can be the cause too
            addWarning(s, UNBOUNDED_SECOND_PHASE_NOTE);
          }
        } finally {
          problem.dispose();
        }
      }
    }
  };

  const solveGroup = (lpMembers: readonly number[], toSolve: readonly number[]) => {
    const superEfficiency = spec.superEfficiency && spec.form !== 'sbm';
    if (superEfficiency || differGreatly) {
      for (const dmu of toSolve) {
        if (control.shouldStop?.()) throw new DOMException('Run cancelled', 'AbortError');
        if (superEfficiency && lpMembers.length === 1) {
          fillOneDmu(spec, first, dmu);
          if (second) fillOneDmu(spec, second, dmu);
        } else {
          const inLp = superEfficiency ? lpMembers.filter((d) => d !== dmu) : lpMembers;
          const lp = differGreatly ? createLp(ctx, spec, inLp, dmuScales(sizes, dmu), dmu) : createLp(ctx, spec, inLp, scales, inLp[0]!);
          try {
            solveOne(lp, dmu);
          } finally {
            disposeQuietly(lp.problem);
          }
        }
        control.onDmuSolved?.();
      }
      return;
    }
    const lp = createLp(ctx, spec, lpMembers, scales, lpMembers[0]!);
    try {
      for (const dmu of toSolve) {
        if (control.shouldStop?.()) throw new DOMException('Run cancelled', 'AbortError');
        solveOne(lp, dmu);
        control.onDmuSolved?.();
      }
    } finally {
      disposeQuietly(lp.problem);
    }
  };

  if (spec.categorical !== null) {
    // categorical_dmus.py: levels in increasing order; each level is compared
    // with itself and all lower levels
    const column = ctx.columns.get(spec.categorical)!;
    const level = (d: number) => pyInt(ctx.data.values[d]![column]!);
    const levels = [...new Set(members.map(level))].sort((a, b) => a - b);
    const cumulative: number[] = [];
    for (const l of levels) {
      const fixed = members.filter((d) => level(d) === l);
      cumulative.push(...fixed);
      cumulative.sort((a, b) => ctx.position[a]! - ctx.position[b]!);
      if (cumulative.length) solveGroup([...cumulative], fixed);
    }
  } else if (members.length) {
    solveGroup(members, members);
  }
  return second ? { first, second } : { first };
}

/** After a Wasm abort, disposing can throw too; the first error is the one to report. */
function disposeQuietly(problem: LpProblem): void {
  try {
    problem.dispose();
  } catch {
    // ignore
  }
}

/** The variable name PuLP makes from a name. */
function pulp(name: string): string {
  return name.replace(/[-+[\] >/]/g, '_');
}
