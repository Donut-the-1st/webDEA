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
import { UNBOUNDED_SECOND_PHASE_NOTE } from '../core/models.ts';
import { formatFloat } from '../core/pyformat.ts';
import { isOn, parameterList, PARAMETER_NAMES, pyStrip } from '../core/params.ts';
import type { Parameters, ReturnsToScale } from '../core/params.ts';
import type { ModelOrientation } from '../core/models.ts';
import { missingByDmu } from '../core/missing-values.ts';
import { nameText } from './read-data.ts';
import type { InputData, Name } from './read-data.ts';

export type OutputValue = string | number;

/**
 * One write call: row and column (from 0) and the value. A DMU name is marked
 * 'name' (pyDEA's write_name), because a name that is a number is written
 * without decimals.
 */
export type Write = readonly [row: number, column: number, value: OutputValue, kind?: 'name'];

/** The rows (from 0) that one model takes on a sheet. */
export interface SheetSection {
  /** ModelOutcome.model, also written on firstRow. */
  model: string;
  orientation: ModelOrientation;
  returnsToScale: ReturnsToScale;
  phase: 1 | 2;
  /** The model's label. */
  firstRow: number;
  /** The row that starts with "DMU", or "Peers" on PeerCount. */
  headingRow: number;
  /** The last row with a value. */
  lastRow: number;
}

export interface OutputSheet {
  name: string;
  writes: Write[];
  /** One per model written on the sheet, from the top; the Parameters sheet has none. The files don't use them. */
  sections?: SheetSection[];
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
  sections?: SheetSection[];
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

function efficiencyScores(ctx: Context, sheet: Sheet, model: ModelOutcome, start: number, label: string): Written {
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
  return { end: row, heading: start + 1 };
}

function peers(ctx: Context, sheet: Sheet, model: ModelOutcome, start: number, label: string): Written {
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
  return { end: row, heading: start + 1 };
}

/** Above the headings of PeerCount, followed by the names of the peers. */
const INEFFICIENT_PEERS_NOTE = 'These peers score below 1, so they are not examples of best practice: ';
// with super efficiency such a peer can be the best there is: no other DMU can take its place
const PEERS_WITHOUT_SCORE_NOTE = 'These peers have no score: ';

function peerCount(ctx: Context, sheet: Sheet, model: ModelOutcome, start: number, label: string): Written {
  sheet.name = 'PeerCount';
  /** The peers of each DMU that has a solution, and their lambdas. */
  const lambdas = model.dmus.map((dmu) => (optimal(dmu) ? new Map(lambdasOf(ctx, dmu).filter(([, value]) => value)) : null));
  const counts = new Map<number, number>();
  for (const peers of lambdas) for (const peer of peers?.keys() ?? []) counts.set(peer, (counts.get(peer) ?? 0) + 1);
  // an efficient DMU has a column even if it is nobody's peer, and a peer has one even if it is not efficient
  const efficient = (d: number) => lambdas[d] !== null && model.dmus[d]!.efficient;
  const columns = [...model.dmus.keys()].filter((d) => efficient(d) || counts.has(d));

  sheet.write(start, 0, label);
  const inefficient = columns.filter((d) => !efficient(d));
  for (const [note, peers] of [
    [INEFFICIENT_PEERS_NOTE, inefficient.filter((d) => lambdas[d])],
    [PEERS_WITHOUT_SCORE_NOTE, inefficient.filter((d) => !lambdas[d])],
  ] as const) {
    if (peers.length) sheet.write(++start, 0, note + peers.map((d) => nameText(ctx.names[d]!)).join(', '));
  }

  sheet.write(start + 1, 0, 'Peers');
  columns.forEach((d, i) => sheet.writeName(start + 1, i + 1, ctx.names[d]!));
  sheet.write(start + 2, 0, 'DMU');
  let row = start + 3;
  model.dmus.forEach((dmu, d) => {
    sheet.writeName(row, 0, ctx.names[d]!);
    const peers = lambdas[d];
    if (peers) columns.forEach((peer, i) => sheet.write(row, i + 1, peers.get(peer) ?? '-'));
    else sheet.write(row, 1, statusText(dmu));
    row++;
  });
  sheet.write(row, 0, 'Peer count');
  columns.forEach((d, i) => sheet.write(row, i + 1, counts.get(d) ?? 0));
  return { end: row, heading: start + 1 };
}

function weights(ctx: Context, sheet: Sheet, model: ModelOutcome, start: number, label: string, weighted: boolean): Written {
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
  return { end: row, heading: start + 1 };
}

function targets(ctx: Context, sheet: Sheet, model: ModelOutcome, startRow: number, label: string): Written {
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
  return { end: row, heading: start + 1 };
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

function onionRank(ctx: Context, sheet: Sheet, model: ModelOutcome, start: number, label: string): Written {
  sheet.name = 'OnionRank';
  // a second phase solution has no ranks of its own: nothing is written
  if (model.phase === 2) return { end: start - 1, heading: null };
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
  return { end: row, heading: start + 2 };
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

/** What a sheet function wrote for a model. */
interface Written {
  /** The next model starts on the row below this one. */
  end: number;
  /** The row of the headings, or null when nothing was written. */
  heading: number | null;
}

type SheetFunction = (ctx: Context, sheet: Sheet, model: ModelOutcome, start: number, label: string) => Written;

/** Writes a model on a sheet and records its rows in the sheet's sections; returns Written.end. */
function writeModel(write: SheetFunction, ctx: Context, sheet: Sheet, model: ModelOutcome, start: number): number {
  const before = sheet.writes.length;
  const { end, heading } = write(ctx, sheet, model, start, model.model);
  sheet.sections ??= [];
  if (heading !== null) {
    let lastRow = heading;
    for (let i = before; i < sheet.writes.length; i++) lastRow = Math.max(lastRow, sheet.writes[i]![0]);
    const { orientation, returnsToScale, phase } = model;
    sheet.sections.push({ model: model.model, orientation, returnsToScale, phase, firstRow: start, headingRow: heading, lastRow });
  }
  return end;
}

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
      starts[i] = writeModel(write, ctx, sheets[i]!, model, starts[i]!) + 1;
    });
  }
  const parameters = new Sheet();
  parametersSheet(parameters, input, names, gaps);
  return [...sheets, parameters];
}
