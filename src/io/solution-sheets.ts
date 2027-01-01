/**
 * The sheets of a solution file, as pyDEA's FileWriter writes them
 * (pyDEA/core/data_processing/write_data.py): EfficiencyScores, Peers,
 * PeerCount, InputOutputWeights, WeightedData (radial only), Targets,
 * OnionRank (peel the onion only) and Parameters. Each model is written
 * below the previous one, at the same rows as in pyDEA.
 *
 * A sheet is kept as the sequence of pyDEA's write calls, because pyDEA's
 * csv writer depends on their order (src/io/output-files.ts).
 *
 * Differences from pyDEA (docs/differences.md): input and output categories
 * come in the run's category order, not Python's set order, and the peers
 * of a DMU (Peers sheet) in file order, not the order of a Python set of
 * DMU codes. Sums over peers (targets) are taken in that order.
 */
import { lpStatusText } from '../core/run.ts';
import type { DmuOutcome, ModelOutcome, RunOutcome } from '../core/run.ts';
import { ZERO_TOLERANCE } from '../core/data.ts';
import { isEfficientScore, UNBOUNDED_SECOND_PHASE_NOTE } from '../core/models.ts';
import { formatFloat } from '../core/pyformat.ts';
import { isOn, parameterList, PARAMETER_NAMES, pyStrip } from '../core/params.ts';
import type { Parameters } from '../core/params.ts';
import { missingByDmu } from '../core/missing-values.ts';
import type { InputData, Name } from './read-data.ts';

export type OutputValue = string | number;

/**
 * One write call: row and column (from 0) and the value. A DMU name is marked
 * 'name' (pyDEA's write_name), because a name that is a number is written
 * without decimals.
 */
export type Write = readonly [row: number, column: number, value: OutputValue, kind?: 'name'];

export interface OutputSheet {
  name: string;
  writes: Write[];
}

/** The sheet's cells: the last value written to each, by row and column. */
export function sheetCells(sheet: OutputSheet): Map<number, Map<number, OutputValue>> {
  const rows = new Map<number, Map<number, OutputValue>>();
  for (const [r, c, v] of sheet.writes) {
    let row = rows.get(r);
    if (!row) rows.set(r, (row = new Map()));
    row.set(c, v);
  }
  return rows;
}

/** pyDEA's write_data.RTS_NOT_AVAILABLE. */
export const RTS_NOT_AVAILABLE = 'n/a';

/** pyDEA's write_data.SUPER_EFFICIENCY_TARGETS_NOTE. */
export const SUPER_EFFICIENCY_TARGETS_NOTE =
  'Super efficiency: for a DMU with efficiency above 1, targets and ' +
  'slacks refer to the frontier of the other DMUs. Non-zero slacks of ' +
  'such a DMU do not mean that it is weakly efficient.';

/** pyDEA's write_data.MISSING_VALUE_TEXT: written for a missing value and for a target or weight that depends on one. */
export const MISSING_VALUE_TEXT = 'missing';

export interface SolutionFileInput {
  outcome: RunOutcome;
  /** The data given to the run; only the DMU names are used, with their type from the file. */
  input: Pick<InputData, 'dmuNames'>;
  /** The parameters written on the Parameters sheet and used to lay out the sheets. */
  params: Parameters;
  /** When the run started (the Parameters sheet's "Run date and time"). */
  runDate: Date;
  /** The run's calculation time in seconds. */
  seconds: number;
}

class Sheet implements OutputSheet {
  name = '';
  writes: Write[] = [];
  write(row: number, column: number, value: OutputValue): void {
    this.writes.push([row, column, value]);
  }
  writeName(row: number, column: number, name: Name): void {
    this.writes.push([row, column, name, 'name']);
  }
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Python's date.strftime('%c') in the C locale (pyDEA on Linux and macOS),
 * in local time: "Sat Dec 19 06:00:16 2026". On Windows pyDEA writes the
 * locale's format instead; the user agreed the run date may differ.
 */
export function formatRunDate(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${DAYS[date.getDay()]} ${MONTHS[date.getMonth()]} ${String(date.getDate()).padStart(2, ' ')} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())} ${date.getFullYear()}`;
}

/** Python's '{0} seconds'.format(timedelta.total_seconds()): microseconds, printed as a Python float. */
export function formatCalculationTime(seconds: number): string {
  return `${formatFloat(Math.round(seconds * 1e6) / 1e6)} seconds`;
}

interface Context {
  names: Name[];
  /** DMU index by the name the outcome uses. */
  index: Map<string, number>;
  values: number[][];
  /** Whether a dummy value stands for the DMU's value of the category. */
  isMissing: (dmu: number, category: string) => boolean;
  column: (category: string) => number;
  /** The categories of each DMU that dummy values stand for, sorted and joined; empty in a run without them. */
  gaps: Map<number, string>;
  /** CATEGORICAL_CATEGORY, or null when it is empty (pyDEA tests strip()). */
  categorical: string | null;
  superEfficiencyNote: boolean;
  nonDiscretionary: Set<string>;
}

const optimal = (dmu: DmuOutcome) => dmu.status === 'optimal';
const statusText = (dmu: DmuOutcome) => lpStatusText(dmu.status);

/** Python's int() of the categorical value: truncation toward zero. */
function categoricalValue(ctx: Context, d: number): number {
  return Math.trunc(ctx.values[d]![ctx.column(ctx.categorical!)]!);
}

/** A DMU's non-zero lambdas as [DMU index, value], in file order. */
function lambdasOf(ctx: Context, dmu: DmuOutcome): [number, number][] {
  return Object.entries(dmu.lambdas ?? {})
    .map(([name, value]) => [ctx.index.get(name)!, value] as [number, number])
    .sort((a, b) => a[0] - b[0]);
}

function efficiencyScores(ctx: Context, sheet: Sheet, model: ModelOutcome, start: number, label: string): number {
  sheet.name = 'EfficiencyScores';
  sheet.write(start, 0, label);
  sheet.write(start + 1, 0, 'DMU');
  sheet.write(start + 1, 1, 'Efficiency');
  if (ctx.categorical !== null) sheet.write(start + 1, 2, `Categorical: ${ctx.categorical}`);
  // the last column, only in a run with dummy values
  const gapColumn = ctx.categorical === null ? 2 : 3;
  if (ctx.gaps.size) sheet.write(start + 1, gapColumn, 'Missing values');
  let row = 0;
  model.dmus.forEach((dmu, d) => {
    row = start + d + 2;
    sheet.writeName(row, 0, ctx.names[d]!);
    sheet.write(row, 1, optimal(dmu) ? dmu.efficiency! : statusText(dmu));
    if (ctx.categorical !== null) sheet.write(row, 2, categoricalValue(ctx, d));
    const gaps = ctx.gaps.get(d);
    if (gaps !== undefined) sheet.write(row, gapColumn, `No value for ${gaps}`);
  });
  return row;
}

function peers(ctx: Context, sheet: Sheet, model: ModelOutcome, start: number, label: string): number {
  sheet.name = 'Peers';
  sheet.write(start, 0, label);
  sheet.write(start + 1, 0, 'DMU');
  sheet.write(start + 1, 2, 'Peer');
  sheet.write(start + 1, 3, 'Lambda');
  const classification = model.dmus.some((dmu) => dmu.rtsClassification !== undefined);
  if (classification) sheet.write(start + 1, 4, 'Classification');
  let row = start + 2;
  model.dmus.forEach((dmu, d) => {
    sheet.writeName(row, 0, ctx.names[d]!);
    if (optimal(dmu)) {
      let once = true;
      for (const [peer, value] of lambdasOf(ctx, dmu)) {
        if (!value) continue;
        sheet.writeName(row, 2, ctx.names[peer]!);
        sheet.write(row, 3, value);
        if (classification && once) {
          sheet.write(row, 4, dmu.rtsClassification ?? RTS_NOT_AVAILABLE);
          once = false;
        }
        row++;
      }
    } else sheet.write(row, 2, statusText(dmu));
    row++;
  });
  return row;
}

function peerCount(ctx: Context, sheet: Sheet, model: ModelOutcome, start: number, label: string): number {
  sheet.name = 'PeerCount';
  sheet.write(start, 0, label);
  sheet.write(start + 1, 0, 'Efficient Peers');
  let column = 1;
  const peerColumns = new Map<number, number>();
  model.dmus.forEach((dmu, d) => {
    if (optimal(dmu) && dmu.efficient) {
      peerColumns.set(d, column);
      sheet.writeName(start + 1, column++, ctx.names[d]!);
    }
  });
  sheet.write(start + 2, 0, 'DMU');
  let row = start + 3;
  const counts = new Map<number, number>();
  model.dmus.forEach((dmu, d) => {
    sheet.writeName(row, 0, ctx.names[d]!);
    if (optimal(dmu)) {
      column = 1;
      const lambdas = new Map(lambdasOf(ctx, dmu));
      model.dmus.forEach((candidate, c) => {
        if (!optimal(candidate)) return;
        // Solution.is_efficient(candidate, lambdas of the row's DMU): the
        // candidate's own lambda is read from the row DMU's lambdas, unless
        // those are empty, when pyDEA loads the candidate's own
        let efficient: boolean;
        if (model.superEfficiency) efficient = candidate.efficiency! >= 1;
        else if (lambdas.size === 0) efficient = candidate.efficient!;
        else efficient = isEfficientScore(candidate.efficiency!, lambdas.get(c) ?? 0);
        if (!efficient) return;
        const value = lambdas.get(c) ?? 0;
        if (value) {
          sheet.write(row, column, value);
          counts.set(c, (counts.get(c) ?? 0) + 1);
        } else sheet.write(row, column, '-');
        column++;
      });
    } else sheet.write(row, 1, statusText(dmu));
    row++;
  });
  sheet.write(row, 0, 'Peer count');
  for (const [d, c] of peerColumns) sheet.write(row, c, counts.get(d) ?? 0);
  return row;
}

function weights(ctx: Context, sheet: Sheet, model: ModelOutcome, start: number, label: string, weighted: boolean): number {
  sheet.name = weighted ? 'WeightedData' : 'InputOutputWeights';
  sheet.write(start, 0, label);
  sheet.write(start + 1, 0, 'DMU');
  sheet.write(start + 1, 1, 'Efficiency');
  let first = 2;
  if (ctx.categorical !== null) {
    sheet.write(start + 1, 2, `Categorical: ${ctx.categorical}`);
    first = 3;
  }
  const { inputs, outputs } = model.spec;
  let column = first;
  for (const category of [...inputs, ...outputs]) sheet.write(start + 1, column++, category);
  const hasVrs = model.solutionType === 'SolutionWithVRS';
  if (hasVrs) sheet.write(start + 1, first + inputs.length + outputs.length, model.rtsLabel!);
  let row = start + 2;
  model.dmus.forEach((dmu, d) => {
    sheet.writeName(row, 0, ctx.names[d]!);
    if (optimal(dmu)) sheet.write(row, 1, dmu.efficiency!);
    if (ctx.categorical !== null) sheet.write(row, 2, categoricalValue(ctx, d));
    if (optimal(dmu)) {
      const multiplier = (category: string) => (weighted ? ctx.values[d]![ctx.column(category)]! : 1);
      // the weight of a dummy value has no meaning
      const cell = (category: string, weight: number) => (ctx.isMissing(d, category) ? MISSING_VALUE_TEXT : multiplier(category) * weight);
      column = first;
      for (const c of inputs) sheet.write(row, column++, cell(c, dmu.inputDuals![c]!));
      for (const c of outputs) sheet.write(row, column++, cell(c, dmu.outputDuals![c]!));
      if (hasVrs) sheet.write(row, column, dmu.vrsDual!);
    } else sheet.write(row, 1, statusText(dmu));
    row++;
  });
  return row;
}

function targets(ctx: Context, sheet: Sheet, model: ModelOutcome, startRow: number, label: string): number {
  sheet.name = 'Targets';
  let start = startRow;
  sheet.write(start, 0, label);
  if (ctx.superEfficiencyNote) {
    start++;
    sheet.write(start, 0, SUPER_EFFICIENCY_TARGETS_NOTE);
  }
  const sbm = model.measure === 'SBM';
  // pyDEA writes only SBM's warnings and this note; it logs the others
  model.dmus.forEach((dmu, d) => {
    for (const warning of dmu.warnings ?? []) {
      if (!sbm && warning !== UNBOUNDED_SECOND_PHASE_NOTE) continue;
      start++;
      sheet.write(start, 0, `${String(ctx.names[d])}: ${warning}`);
    }
  });
  ['DMU', 'Category', 'Original', 'Target', 'Radial', 'Non-radial'].forEach((h, c) => sheet.write(start + 1, c, h));
  if (ctx.categorical !== null) sheet.write(start + 1, 6, `Categorical: ${ctx.categorical}`);
  const { inputs, outputs } = model.spec;
  const outputSet = new Set(outputs);
  const inputSet = new Set(inputs);
  let row = start + 2;
  model.dmus.forEach((dmu, d) => {
    sheet.writeName(row, 0, ctx.names[d]!);
    if (optimal(dmu)) {
      let once = true;
      const lambdas = lambdasOf(ctx, dmu);
      const score = dmu.efficiency!;
      for (const category of [...inputs, ...outputs]) {
        sheet.write(row, 1, category);
        const column = ctx.column(category);
        const original = ctx.values[d]![column]!;
        const missing = ctx.isMissing(d, category);
        sheet.write(row, 2, missing ? MISSING_VALUE_TEXT : original);
        if (missing || lambdas.some(([peer]) => ctx.isMissing(peer, category))) {
          // the value of the DMU or of a peer is missing: the target is not known
          for (const c of [3, 4, 5]) sheet.write(row, c, MISSING_VALUE_TEXT);
        } else {
          // targets_and_slacks.calculate_target
          let target = 0;
          for (const [peer, value] of lambdas) target += value * ctx.values[peer]![column]!;
          let radial = 0;
          if (!sbm) radial = radialReduction(category, original, score, model.orientation, ctx.nonDiscretionary, inputSet, outputSet);
          let nonRadial = target - original - radial;
          if (Math.abs(nonRadial) < ZERO_TOLERANCE) nonRadial = 0;
          sheet.write(row, 3, target);
          sheet.write(row, 4, radial);
          sheet.write(row, 5, nonRadial);
        }
        if (once) {
          if (ctx.categorical !== null) sheet.write(row, 6, categoricalValue(ctx, d));
          sheet.write(row + 1, 0, score);
          once = false;
        }
        row++;
      }
    } else sheet.write(row, 1, statusText(dmu));
    row += 2;
  });
  return row;
}

/** targets_and_slacks.calculate_radial_reduction. */
function radialReduction(
  category: string,
  original: number,
  score: number,
  orientation: string,
  nonDiscretionary: Set<string>,
  inputs: Set<string>,
  outputs: Set<string>,
): number {
  if (nonDiscretionary.has(category)) return 0;
  let factor: number;
  if (orientation === 'input') {
    if (outputs.has(category)) return 0;
    factor = score;
  } else {
    if (inputs.has(category)) return 0;
    factor = 1 / score;
  }
  return (factor - 1) * original;
}

function onionRank(ctx: Context, sheet: Sheet, model: ModelOutcome, start: number, label: string): number {
  sheet.name = 'OnionRank';
  // a second phase solution has no ranks of its own: nothing is written
  if (model.phase === 2) return start - 1;
  sheet.write(start, 0, label);
  sheet.write(start + 1, 0, 'Tier / Rank is the run in which DMU became efficient');
  sheet.write(start + 2, 0, 'DMU');
  sheet.write(start + 2, 1, 'Efficiency');
  sheet.write(start + 2, 2, 'Tier / Rank');
  const withinTier = model.spec.superEfficiency;
  if (withinTier) sheet.write(start + 2, 3, 'Super efficiency within tier');
  let row = start + 3;
  model.dmus.forEach((dmu, d) => {
    sheet.writeName(row, 0, ctx.names[d]!);
    sheet.write(row, 1, optimal(dmu) ? dmu.efficiency! : statusText(dmu));
    sheet.write(row, 2, dmu.onionRank!);
    if (withinTier && dmu.superEfficiencyWithinTier !== undefined) sheet.write(row, 3, dmu.superEfficiencyWithinTier);
    row++;
  });
  return row;
}

function parametersSheet(sheet: Sheet, input: SolutionFileInput, names: Name[], gaps: Map<number, string>): void {
  sheet.name = 'Parameters';
  sheet.write(0, 0, 'Run date and time:');
  sheet.write(0, 1, formatRunDate(input.runDate));
  sheet.write(1, 0, 'Calculation time:');
  sheet.write(1, 1, formatCalculationTime(input.seconds));
  sheet.write(2, 0, 'Parameter name');
  sheet.write(2, 1, 'Value');
  PARAMETER_NAMES.forEach((name, i) => {
    sheet.write(3 + i, 0, name);
    sheet.write(3 + i, 1, input.params[name]);
  });
  let row = 3 + PARAMETER_NAMES.length;
  const list = (title: string, dmus: [Name, string][]) => {
    if (!dmus.length) return;
    row++;
    sheet.write(row, 0, title);
    sheet.write(row, 1, 'No value for');
    row++;
    for (const [name, categories] of dmus) {
      sheet.writeName(row, 0, name);
      sheet.write(row, 1, categories);
      row++;
    }
  };
  const { outcome } = input;
  list(
    'Missing values replaced by dummy values',
    [...gaps].map(([dmu, categories]) => [names[dmu]!, categories]),
  );
  list(
    'DMUs left out because of missing values',
    outcome.leftOut.map((dmu) => [input.input.dmuNames[dmu.index]!, dmu.categories.join(', ')]),
  );
}

type SheetFunction = (ctx: Context, sheet: Sheet, model: ModelOutcome, start: number, label: string) => number;

/**
 * pyDEA's FileWriter: the sheets of the solution file for every model of a
 * run, in pyDEA's sheet order, with the Parameters sheet last.
 */
export function solutionSheets(input: SolutionFileInput): OutputSheet[] {
  const { outcome, params } = input;
  const { data } = outcome;
  const names = outcome.keptDmus.map((d) => input.input.dmuNames[d]!);
  const missing = new Set((data.missing ?? []).map(([d, category]) => `${d},${category}`));
  const categoryColumns = new Map(data.categories.map((c, i) => [c, i]));
  // for the EfficiencyScores and Parameters sheets
  const gaps = new Map(missingByDmu(data).map(({ dmu, categories }) => [dmu, categories.sort().join(', ')]));
  const ctx: Context = {
    names,
    index: new Map(data.dmus.map((name, i) => [name, i])),
    values: data.values,
    isMissing: (d, category) => missing.size > 0 && missing.has(`${d},${category}`),
    column: (category) => {
      const column = categoryColumns.get(category);
      if (column === undefined) throw new Error(`Unknown category: ${category}`);
      return column;
    },
    gaps,
    categorical: pyStrip(params.CATEGORICAL_CATEGORY) ? params.CATEGORICAL_CATEGORY : null,
    superEfficiencyNote: isOn(params.USE_SUPER_EFFICIENCY),
    nonDiscretionary: new Set(parameterList(params.NON_DISCRETIONARY_CATEGORIES)),
  };
  const functions: SheetFunction[] = [efficiencyScores, peers, peerCount, (c, s, m, r, l) => weights(c, s, m, r, l, false)];
  // pyDEA leaves WeightedData out when MODEL_TYPE.strip() is SBM (Python's
  // strip, as the run routine uses to choose the model)
  if (pyStrip(params.MODEL_TYPE) !== 'SBM') functions.push((c, s, m, r, l) => weights(c, s, m, r, l, true));
  functions.push(targets);
  if (isOn(params.PEEL_THE_ONION)) functions.push(onionRank);

  const sheets = functions.map(() => new Sheet());
  const starts = functions.map(() => 0);
  for (const model of outcome.models) {
    functions.forEach((write, i) => {
      starts[i] = write(ctx, sheets[i]!, model, starts[i]!, model.model) + 1;
    });
  }
  const parameters = new Sheet();
  parametersSheet(parameters, input, names, gaps);
  return [...sheets, parameters];
}
