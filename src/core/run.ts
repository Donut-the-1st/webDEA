/**
 * A whole DEA run, as pyDEA's RunMethodBase.run does it after reading the
 * data (pyDEA/core/utils/run_routine.py, model_builder.py, model_factory.py,
 * peel_the_onion.py): validate the data and parameters, build one model per
 * returns to scale and orientation, solve them (peeling the onion if asked),
 * and label returns to scale. Writing the output files is phase 4.
 */
import { LpBuildError } from '../solver/lp.ts';
import type { LpStatus } from '../solver/lp.ts';
import type { Highs } from '../solver/highs.ts';
import { checkUniqueDmuNames } from './data.ts';
import type { DeaData, DmuResult, SourceData } from './data.ts';
import { prepareData } from './missing-values.ts';
import type { PreparedData } from './missing-values.ts';
import { createContext, isEfficient, runModel } from './models.ts';
import type { DeaContext, DmuStatus, ModelOrientation, ModelRun, ModelSolution, ModelSpec, RunControl } from './models.ts';
import { DeaError, isOn, parameterList, parseReturnsToScale, pyFloat, pyRepr, pyStrip } from './params.ts';
import type { Parameters, ReturnsToScale } from './params.ts';
import { createBounds, createRatioBounds, createRatioTexts, describeRestrictionProblems } from './restrictions.ts';
import type { RestrictionKind } from './restrictions.ts';
import { formatFloat } from './pyformat.ts';
import { describeBadCells } from './bad-cells.ts';

export type SolutionType = 'Solution' | 'SolutionWithVRS' | 'SolutionWithSuperEfficiency';

/** One DMU's results in one model. */
export interface DmuOutcome extends Omit<DmuResult, 'status'> {
  name: string;
  status: DmuStatus;
  /** pyDEA's Solution.is_efficient, for DMUs with a score. */
  efficient?: boolean;
  rtsClassification?: 'CRS' | 'IRS' | 'DRS';
  warnings?: string[];
  /** Peel the onion: tier, or 'Infeasible/unbounded' if peeling stopped before the DMU's tier. */
  onionRank?: number | string;
  /** Peel the onion with super efficiency: the DMU's super efficiency within its tier, or a status text. */
  superEfficiencyWithinTier?: number | string;
}

/** The results of one model (or of its second phase). */
export interface ModelOutcome {
  /** pyDEA's model string, e.g. "input orientation, VRS" or "SBM non-oriented, CRS second phase". */
  model: string;
  measure: 'radial' | 'SBM';
  orientation: ModelOrientation;
  returnsToScale: ReturnsToScale;
  phase: 1 | 2;
  solutionType: SolutionType;
  /** Whether scores above 1 are allowed (pyDEA's SolutionWithSuperEfficiency, also inside a SolutionWithVRS). */
  superEfficiency: boolean;
  /** The label of the VRS dual column (the returns to scale of a non-CRS model). */
  rtsLabel?: ReturnsToScale;
  /** The model's options, as runDea derived them from the parameters. */
  spec: ModelSpec;
  /** One entry per DMU of the run (RunOutcome.data), in file order. */
  dmus: DmuOutcome[];
}

export interface RunOutcome extends PreparedData {
  models: ModelOutcome[];
  /** Errors pyDEA reports after writing the results (peel the onion stopped early). */
  errors: string[];
}

export interface RunOptions {
  /**
   * Order in which input and output categories are used (LP rows and
   * columns). Defaults to the order of INPUT_CATEGORIES and
   * OUTPUT_CATEGORIES. pyDEA uses Python's set order; tests pass the order
   * pyDEA used to get identical LPs.
   */
  categoryOrder?: { inputs: string[]; outputs: string[] };
  control?: RunProgress;
}

export interface RunProgress extends RunControl {
  /** Called after each LP of the models written to the output, with the number of DMUs solved and the total. */
  onProgress?: (done: number, total: number) => void;
}

const LP_STATUS_TEXT: Record<DmuStatus, string> = {
  notSolved: 'Not Solved',
  optimal: 'Optimal',
  infeasible: 'Infeasible',
  unbounded: 'Unbounded',
  error: 'Not solved: solver error',
  unknown: 'Not solved: solver error',
  infeasibleOrUnbounded: 'Infeasible or unbounded',
  negativeScore: 'No valid score: weight restrictions are inconsistent with the data',
};

/** pyDEA's lp_utils.lp_status_text. */
export function lpStatusText(status: DmuStatus): string {
  return LP_STATUS_TEXT[status];
}

/** pyDEA's peel_the_onion.EXTREME_EFFICIENT. */
export const EXTREME_EFFICIENT = 'Extreme efficient (super efficiency infeasible)';
/** pyDEA's NOT_RANKED_NO_VALID_SCORE: the rank of a DMU with no valid score when the peel stops only on such DMUs. */
export const NOT_RANKED_NO_VALID_SCORE = 'Not ranked: weight restrictions are inconsistent with the data';
/** pyDEA's NOT_RANKED_PEEL_STOPPED: the rank of the other DMUs without a tier then. */
export const NOT_RANKED_PEEL_STOPPED = 'Not ranked: peel the onion stopped early';

/**
 * pyDEA's read_data.validate_data: there must be categories and DMUs, every
 * DMU has a value for every category, and no value is negative.
 */
/**
 * pyDEA's read_data.find_data_error: the first problem of the data, or null
 * if it is valid. Every value must be a finite number that is not negative,
 * also in the columns the model does not use.
 */
export function findDataError(data: DeaData): string | null {
  if (data.categories.length === 0) return 'The data has no categories';
  if (data.dmus.length === 0) return 'The data has no DMUs';
  const seen = new Set<string>();
  for (const c of data.categories) {
    if (seen.has(c)) return `Category <${c}> appears more than once in the data`;
    seen.add(c);
  }
  for (let d = 0; d < data.dmus.length; d++) {
    const row = data.values[d] ?? [];
    if (row.length !== data.categories.length) {
      return `DMU <${data.dmus[d]}> has ${row.length} values, but there are ${data.categories.length} categories`;
    }
    for (let k = 0; k < row.length; k++) {
      const value = row[k]!;
      if (value < 0 || !Number.isFinite(value)) {
        const rule = Number.isFinite(value) ? 'Values must not be negative' : 'Values must be finite numbers';
        return `DMU <${data.dmus[d]}> has the value ${formatFloat(value)} for category <${data.categories[k]}>. ${rule}`;
      }
    }
  }
  return null;
}

/** pyDEA's run stops with "Some of the input data is not correct: <the problem>" (see findDataError). */
export function validateData(data: DeaData): void {
  const problem = findDataError(data);
  if (problem !== null) throw new DeaError(`Some of the input data is not correct: ${problem}`);
}

/** Python's repr of a set of strings, for pyDEA's check_categories message. */
function setRepr(items: Iterable<string>): string {
  return `{${[...items].map(pyRepr).join(', ')}}`;
}

/** pyDEA's dea_utils.check_categories. */
function checkCategories(toCheck: Iterable<string>, categories: readonly string[], message = ''): void {
  for (const c of toCheck) {
    if (!categories.includes(c)) throw new DeaError(message || `Category <${c}> is not present in categories: ${setRepr(categories)}`);
  }
}

/** pyDEA's dea_utils.check_some_categories_discretionary. */
function checkSomeDiscretionary(nd: ReadonlySet<string>, categories: readonly string[], side: string): void {
  if (categories.length && categories.every((c) => nd.has(c))) {
    throw new DeaError(`Too many non-discretionary categories. At least one ${side} must be discretionary`);
  }
}

interface ModelPlan {
  spec: ModelSpec;
  label: string;
}

/** pyDEA's model_factory.get_model_type. */
function modelType(params: Parameters): 'radial' | 'SBM' {
  const value = pyStrip(params.MODEL_TYPE);
  if (value === '' || value === 'radial') return 'radial';
  if (value === 'SBM') return 'SBM';
  throw new DeaError(`Invalid value of parameter <MODEL_TYPE>: <${value}>. Allowed values are radial and SBM`);
}

/** pyDEA's dea_utils.create_params_str. */
function modelLabel(params: Parameters, orientation: string, rts: string): string {
  if (pyStrip(params.MODEL_TYPE) === 'SBM') {
    return orientation === 'non' ? `SBM non-oriented, ${rts}` : `SBM ${orientation} orientation, ${rts}`;
  }
  return `${orientation} orientation, ${rts}`;
}

/** pyDEA's dea_utils.parse_multiplier_model_tolerance. */
export function multiplierTolerance(text: string): number {
  const name = 'MULTIPLIER_MODEL_TOLERANCE';
  const value = pyStrip(text);
  if (value === '') throw new DeaError(`Parameter <${name}> must be set for the multiplier form, for example to 0`);
  let tolerance: number;
  try {
    tolerance = pyFloat(value);
  } catch (error) {
    if (!(error instanceof DeaError)) throw error;
    throw new DeaError(`Parameter <${name}> must be a number, not <${value}>`);
  }
  if (!Number.isFinite(tolerance)) throw new DeaError(`Parameter <${name}> must be a finite number, not <${value}>`);
  if (tolerance < 0) throw new DeaError(`Parameter <${name}> must be 0 or more, not <${value}>`);
  return tolerance;
}

/** pyDEA's model_factory.create_model for one returns to scale and orientation, as a spec. */
function createSpec(
  params: Parameters,
  data: DeaData,
  inputs: string[],
  outputs: string[],
  orientation: string,
  rts: ReturnsToScale,
): ModelSpec {
  const categories = data.categories;
  const categorySet = new Set(categories);
  const weak = new Set(parameterList(params.WEAKLY_DISPOSAL_CATEGORIES));
  const nd = new Set(parameterList(params.NON_DISCRETIONARY_CATEGORIES));
  const categorical = params.CATEGORICAL_CATEGORY;
  const checkCategorical = () => {
    if (categorical && !categorySet.has(categorical)) throw new DeaError(`Category <${categorical}> does not exist`);
  };
  const base = {
    rts,
    inputs,
    outputs,
    nonDiscretionary: nd,
    weaklyDisposable: weak,
    categorical: categorical || null,
  };

  if (modelType(params) === 'SBM') {
    // model_factory.check_sbm_options
    const problems: string[] = [];
    if (params.DEA_FORM === 'multi') {
      problems.push('the multiplier form (SBM is solved in the envelopment form; its weights are reported from the duals)');
    }
    if (params.MAXIMIZE_SLACKS) problems.push('two phase (SBM already maximises the slacks)');
    if (params.USE_SUPER_EFFICIENCY) problems.push('super efficiency');
    if (
      parameterList(params.ABS_WEIGHT_RESTRICTIONS).length ||
      parameterList(params.VIRTUAL_WEIGHT_RESTRICTIONS).length ||
      parameterList(params.PRICE_RATIO_RESTRICTIONS).length
    ) {
      problems.push('weight restrictions');
    }
    if (problems.length) throw new DeaError(`SBM cannot be combined with ${problems.join(', ')}`);
    if (orientation !== 'input' && orientation !== 'output' && orientation !== 'non') {
      throw new DeaError('Unexpected value of parameter <ORIENTATION>');
    }
    if (weak.size) checkCategories(weak, categories);
    if (nd.size) {
      if (orientation === 'input') {
        checkCategories(nd, inputs, 'For input-oriented model only input categories can be non-discretionary');
        checkSomeDiscretionary(nd, inputs, 'input');
      } else if (orientation === 'output') {
        checkCategories(nd, outputs, 'For output-oriented model only output categories can be non-discretionary');
        checkSomeDiscretionary(nd, outputs, 'output');
      } else {
        checkCategories(nd, categories);
        checkSomeDiscretionary(nd, [...inputs, ...outputs], 'input or output');
      }
    }
    checkCategorical();
    return {
      ...base,
      form: 'sbm',
      orientation,
      absBounds: [],
      virtualBounds: [],
      priceRatioBounds: [],
      superEfficiency: false,
      twoPhase: false,
      tolerance: 0,
    };
  }

  if (orientation === 'non') throw new DeaError('Orientation <non> (non-oriented) is only available with <MODEL_TYPE> SBM');
  const form = params.DEA_FORM;
  if (form !== 'env' && form !== 'multi') throw new DeaError('Invalid value of parameter <DEA_FORM>');
  if (weak.size) checkCategories(weak, categories);
  if (orientation === 'input' || orientation === 'output') {
    if (nd.size) {
      const side = orientation === 'input' ? inputs : outputs;
      checkCategories(nd, side, `For ${orientation}-oriented model only ${orientation} categories can be non-discretionary`);
      checkSomeDiscretionary(nd, side, orientation);
    }
  } else {
    throw new DeaError('Unexpected value of parameter <ORIENTATION>');
  }
  const tolerance = form === 'multi' ? multiplierTolerance(params.MULTIPLIER_MODEL_TOLERANCE) : 0;
  const bounds = (kind: RestrictionKind) => createBounds(parameterList(params[kind]), categorySet, kind);
  const absBounds = bounds('ABS_WEIGHT_RESTRICTIONS');
  const virtualBounds = bounds('VIRTUAL_WEIGHT_RESTRICTIONS');
  const ratioTexts = parameterList(params.PRICE_RATIO_RESTRICTIONS);
  const priceRatioBounds = createRatioBounds(ratioTexts, categorySet, weak);
  const twoPhase = isOn(params.MAXIMIZE_SLACKS);
  if (twoPhase && form === 'multi') throw new DeaError("Two phase model doesn't work with multiplier model");
  // the second phase does not take these restrictions into account
  if (twoPhase && [params.ABS_WEIGHT_RESTRICTIONS, params.VIRTUAL_WEIGHT_RESTRICTIONS].some((text) => parameterList(text).length)) {
    throw new DeaError(
      "Two phase can't be used with absolute or virtual weight restrictions, because its peers and targets would be wrong. Turn off two phase, or remove the restrictions.",
    );
  }
  checkCategorical();
  return {
    ...base,
    form,
    orientation,
    absBounds,
    virtualBounds,
    priceRatioBounds,
    priceRatioTexts: createRatioTexts(ratioTexts, categorySet),
    superEfficiency: isOn(params.USE_SUPER_EFFICIENCY),
    twoPhase,
    tolerance,
  };
}

/** model_builder.build_models: one model per returns to scale and orientation. */
function buildModels(params: Parameters, data: DeaData, inputs: string[], outputs: string[]): ModelPlan[] {
  const rtsValues = parseReturnsToScale(params.RETURN_TO_SCALE);
  const orientations = params.ORIENTATION === 'both' ? ['input', 'output'] : [params.ORIENTATION];
  const plans: ModelPlan[] = [];
  for (const rts of rtsValues) {
    for (const orientation of orientations) {
      plans.push({ spec: createSpec(params, data, inputs, outputs, orientation, rts), label: modelLabel(params, orientation, rts) });
    }
  }
  return plans;
}

/** model_factory.add_input_and_output_categories. */
function inputAndOutputCategories(params: Parameters, data: DeaData, options: RunOptions): { inputs: string[]; outputs: string[] } {
  const known = new Set(data.categories);
  const inputs = parameterList(params.INPUT_CATEGORIES);
  const outputs = parameterList(params.OUTPUT_CATEGORIES);
  for (const c of inputs) if (!known.has(c)) throw new DeaError(pyRepr(`${c} is not present in categories list`));
  for (const c of outputs) {
    if (!known.has(c)) throw new DeaError(pyRepr(`${c} is not present in categories list`));
    if (inputs.includes(c)) throw new DeaError(`Category: ${c} was previously added to input categories`);
  }
  if (!inputs.length || !outputs.length) throw new DeaError('Both input and output categories must be specified');
  const order = options.categoryOrder;
  if (order) {
    const same = (a: string[], b: string[]) => a.length === b.length && a.every((c) => b.includes(c));
    if (!same(order.inputs, inputs) || !same(order.outputs, outputs)) {
      throw new Error('categoryOrder must hold the same categories as INPUT_CATEGORIES and OUTPUT_CATEGORIES');
    }
    return { inputs: [...order.inputs], outputs: [...order.outputs] };
  }
  return { inputs, outputs };
}

/** The same spec without super efficiency and two phase (build_tier_model and the RTS models). */
const standard = (spec: ModelSpec): ModelSpec => ({ ...spec, superEfficiency: false, twoPhase: false });

interface PeelResult {
  run: ModelRun;
  ranks: Map<number, number | string>;
  superEfficiency: Map<number, number | string> | null;
  ok: boolean;
  /** The peel stopped only because DMUs have no valid score (pyDEA's stopped_on_invalid_scores_only). */
  stoppedOnInvalidScoresOnly: boolean;
}

/** peel_the_onion._within_tier_value. */
function withinTierValue(solution: ModelSolution, dmu: number): number | string {
  const s = solution.dmus.get(dmu)!;
  const status = s.status;
  if (status === 'optimal') return s.efficiency!;
  if (status === 'infeasible' || status === 'unbounded' || status === 'infeasibleOrUnbounded') return EXTREME_EFFICIENT;
  return lpStatusText(status);
}

/** peel_the_onion.peel_the_onion_method with the tier and within-tier models run_routine builds. */
function peelTheOnion(ctx: DeaContext, spec: ModelSpec, control: RunControl): PeelResult {
  const all = ctx.codeOrder;
  const ranks = new Map<number, number | string>(all.map((d) => [d, 'Infeasible/unbounded']));
  const superSpec = spec.superEfficiency ? { ...spec, twoPhase: false } : null;
  const superRanks = superSpec ? new Map<number, number | string>() : null;
  const tierSpec = standard(spec);
  const run = runModel(ctx, spec, all, control);
  let solution: ModelSolution = spec.superEfficiency || spec.twoPhase ? runModel(ctx, tierSpec, all).first : run.first;
  let superSolution = run.first;
  let current = [...all];
  let rank = 1;
  for (;;) {
    if (superSpec && rank > 1) superSolution = runModel(ctx, superSpec, current).first;
    let remove: number[] = [];
    const notEfficient: number[] = [];
    const failedStatuses = new Set<string>();
    for (const dmu of current) {
      const status = solution.dmus.get(dmu)?.status ?? 'notSolved';
      if (status !== 'optimal') failedStatuses.add(status);
      else if (isEfficient(solution, dmu)) {
        ranks.set(dmu, rank);
        remove.push(dmu);
      } else notEfficient.push(dmu);
    }
    if (failedStatuses.size) {
      const invalidOnly = failedStatuses.size === 1 && failedStatuses.has('negativeScore');
      if (invalidOnly) {
        // every LP is optimal: the DMUs without a tier are not infeasible or unbounded
        for (const dmu of notEfficient) ranks.set(dmu, NOT_RANKED_PEEL_STOPPED);
        for (const dmu of current) if (solution.dmus.get(dmu)?.status !== 'optimal') ranks.set(dmu, NOT_RANKED_NO_VALID_SCORE);
        // the efficient DMUs of this tier keep it, so they get their within-tier super efficiency too
        if (superRanks) for (const dmu of remove) superRanks.set(dmu, withinTierValue(superSolution, dmu));
      }
      return { run, ranks, superEfficiency: superRanks, ok: false, stoppedOnInvalidScoresOnly: invalidOnly };
    }
    if (!remove.length) {
      for (const dmu of notEfficient) ranks.set(dmu, rank);
      remove = notEfficient;
    }
    if (superRanks) for (const dmu of remove) superRanks.set(dmu, withinTierValue(superSolution, dmu));
    const removed = new Set(remove);
    current = current.filter((d) => !removed.has(d));
    if (!current.length) break;
    rank++;
    solution = runModel(ctx, tierSpec, current).first;
  }
  return { run, ranks, superEfficiency: superRanks, ok: true, stoppedOnInvalidScoresOnly: false };
}

/** run_routine.classify_returns_to_scale for one orientation. */
function classify(ctx: DeaContext, crs: ModelSolution, vrs: ModelSolution): Map<number, 'CRS' | 'IRS' | 'DRS'> {
  const result = new Map<number, 'CRS' | 'IRS' | 'DRS'>();
  ctx.data.dmus.forEach((_, d) => {
    const c = crs.dmus.get(d);
    const v = vrs.dmus.get(d);
    if (c?.efficiency === undefined || v?.efficiency === undefined) return;
    if (Math.abs(c.efficiency - v.efficiency) <= 1e-10) result.set(d, 'CRS');
    else {
      let sum = 0;
      for (const l of c.lambdas?.values() ?? []) sum += l;
      result.set(d, sum < 1 ? 'IRS' : 'DRS');
    }
  });
  return result;
}

function outcome(ctx: DeaContext, plan: ModelPlan, solution: ModelSolution, phase: 1 | 2): ModelOutcome {
  const { spec } = plan;
  const names = ctx.data.dmus;
  return {
    model: phase === 2 ? `${plan.label} second phase` : plan.label,
    measure: spec.form === 'sbm' ? 'SBM' : 'radial',
    orientation: spec.orientation,
    returnsToScale: spec.rts,
    phase,
    solutionType: solution.vrsLabel ? 'SolutionWithVRS' : solution.superEfficiency ? 'SolutionWithSuperEfficiency' : 'Solution',
    superEfficiency: solution.superEfficiency,
    ...(solution.vrsLabel ? { rtsLabel: solution.vrsLabel } : {}),
    spec,
    dmus: names.map((name, d) => {
      const s = solution.dmus.get(d);
      const out: DmuOutcome = { name, status: s?.status ?? 'notSolved' };
      if (s?.efficiency !== undefined) {
        out.efficiency = s.efficiency;
        out.lambdas = Object.fromEntries([...(s.lambdas ?? [])].map(([j, v]) => [names[j]!, v]));
        out.inputDuals = { ...s.inputDuals };
        out.outputDuals = { ...s.outputDuals };
        if (s.vrsDual !== undefined) out.vrsDual = s.vrsDual;
        out.efficient = isEfficient(solution, d);
      }
      if (s?.warnings?.length) out.warnings = [...s.warnings];
      return out;
    }),
  };
}

/**
 * Runs pyDEA's models on the data with the given parameters. Throws a
 * DeaError with pyDEA's message (or an equivalent one) when pyDEA would
 * stop with an error.
 */
/**
 * Runs every model the parameters ask for, as pyDEA's run routine does.
 * Throws DeaError with pyDEA's message (or a clearer one, see
 * docs/differences.md) when the parameters or data are not valid.
 */
export function runDea(highs: Highs, data: SourceData, params: Parameters, options: RunOptions = {}): RunOutcome {
  try {
    return runAll(highs, data, params, options);
  } catch (error) {
    // pyDEA's describe_run_error, around PuLP's "HiGHS: cannot add the ..., check for very large coefficients"
    if (error instanceof LpBuildError) {
      throw new DeaError(
        `The solver cannot accept the linear program: check the data and the weight restrictions for very large values (1e15 or more) or values very close to 0. (${error.message})`,
      );
    }
    throw error;
  }
}

/** pyDEA's _find_categorical_problem: a categorical variable that is also an input or output, or null if there is none. */
function describeCategoricalProblem(params: Parameters): string | null {
  const categorical = pyStrip(params.CATEGORICAL_CATEGORY);
  if (![...parameterList(params.INPUT_CATEGORIES), ...parameterList(params.OUTPUT_CATEGORIES)].includes(categorical)) return null;
  return `Category <${categorical}> can't be the categorical variable, because it is also an input or output.`;
}

function runAll(highs: Highs, source: SourceData, params: Parameters, options: RunOptions): RunOutcome {
  // of all the DMUs: pyDEA checks the names, then the categorical variable,
  // the values of the used categories and the weight restrictions, before it
  // leaves DMUs out
  checkUniqueDmuNames(source, 'Some DMUs have the same name');
  const twoRoles = describeCategoricalProblem(params);
  if (twoRoles) throw new DeaError(twoRoles);
  const bad = describeBadCells(
    source.categories,
    source.dmus.map((name, d) => [name, ...(source.values[d] ?? [])]),
    [...parameterList(params.INPUT_CATEGORIES), ...parameterList(params.OUTPUT_CATEGORIES), params.CATEGORICAL_CATEGORY],
  );
  if (bad) throw new DeaError(bad);
  const unusable = describeRestrictionProblems(params, new Set(source.categories));
  if (unusable) throw new DeaError(unusable);
  const prepared = prepareData(source, params);
  const { data } = prepared;
  validateData(data);
  const { inputs, outputs } = inputAndOutputCategories(params, data, options);
  const plans = buildModels(params, data, inputs, outputs);
  // the data must be finite where the LPs use it. pyDEA stops with PuLP's
  // "Cannot multiply variables with NaN/inf values"; webDEA names the value
  // (docs/differences.md)
  for (const c of [...inputs, ...outputs]) {
    const column = data.categories.indexOf(c);
    const d = data.values.findIndex((row) => !Number.isFinite(row[column]!));
    if (d >= 0) {
      throw new DeaError(`DMU <${data.dmus[d]}> has the value ${formatFloat(data.values[d]![column]!)} for category <${c}>. Values must be finite numbers`);
    }
  }
  const rtsValues = parseReturnsToScale(params.RETURN_TO_SCALE);
  const hasCrsAndVrs = rtsValues.includes('CRS') && rtsValues.includes('VRS');
  const superEfficiency = isOn(params.USE_SUPER_EFFICIENCY);
  const sbm = modelType(params) === 'SBM';
  const needsStandardModels = hasCrsAndVrs && superEfficiency && !sbm;
  const peel = isOn(params.PEEL_THE_ONION);

  const ctx = createContext(highs, data);
  const control = options.control ?? {};
  const total = plans.length * data.dmus.length;
  let done = 0;
  const counted: RunControl = {
    shouldStop: control.shouldStop,
    onDmuSolved: () => {
      done++;
      control.onDmuSolved?.();
      control.onProgress?.(Math.min(done, total), total);
    },
  };

  const models: ModelOutcome[] = [];
  const firstSolutions: { plan: ModelPlan; solution: ModelSolution; index: number }[] = [];
  const failedPeels: string[] = [];
  // peels that stopped only because DMUs have no valid score
  const invalidScorePeels: string[] = [];
  for (const plan of plans) {
    let run: ModelRun;
    let ranks: Map<number, number | string> | undefined;
    let superRanks: Map<number, number | string> | null = null;
    if (peel) {
      const result = peelTheOnion(ctx, plan.spec, counted);
      run = result.run;
      ranks = result.ranks;
      superRanks = result.superEfficiency;
      if (result.stoppedOnInvalidScoresOnly) invalidScorePeels.push(plan.label);
      else if (!result.ok) failedPeels.push(plan.label);
    } else {
      run = runModel(ctx, plan.spec, ctx.codeOrder, counted);
    }
    const first = outcome(ctx, plan, run.first, 1);
    if (ranks) {
      first.dmus.forEach((dmu, d) => {
        dmu.onionRank = ranks.get(d)!;
        if (superRanks?.has(d)) dmu.superEfficiencyWithinTier = superRanks.get(d)!;
      });
    }
    firstSolutions.push({ plan, solution: run.first, index: models.length });
    models.push(first);
    if (run.second) models.push(outcome(ctx, plan, run.second, 2));
  }

  // returns-to-scale labels from the radial CRS and VRS solutions; with super
  // efficiency, from standard models solved for this (not written)
  if (hasCrsAndVrs && !sbm) {
    for (const orientation of ['input', 'output'] as const) {
      const find = (rts: ReturnsToScale) => firstSolutions.find((f) => f.plan.spec.orientation === orientation && f.plan.spec.rts === rts);
      const crs = find('CRS');
      const vrs = find('VRS');
      if (!crs || !vrs) continue;
      const classification = needsStandardModels
        ? classify(ctx, runModel(ctx, standard(crs.plan.spec), ctx.codeOrder).first, runModel(ctx, standard(vrs.plan.spec), ctx.codeOrder).first)
        : classify(ctx, crs.solution, vrs.solution);
      for (const f of [crs, vrs]) {
        models[f.index]!.dmus.forEach((dmu, d) => {
          const label = classification.get(d);
          if (label) dmu.rtsClassification = label;
        });
      }
    }
  }
  const peelErrors: string[] = [];
  if (failedPeels.length) peelErrors.push(`Peel the onion stopped early because an LP has no optimal solution in: ${failedPeels.join('; ')}`);
  if (invalidScorePeels.length) {
    peelErrors.push(
      `Peel the onion stopped early because the weight restrictions are inconsistent with the data (a DMU has no valid score) in: ${invalidScorePeels.join('; ')}`,
    );
  }
  // pyDEA shows them as one message, one line each
  const errors = peelErrors.length ? [peelErrors.join('\n')] : [];
  return { ...prepared, models, errors };
}
