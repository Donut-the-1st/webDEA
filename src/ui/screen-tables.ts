/**
 * The tables of the Solution tab, made from the sheets of the solution file,
 * so that the screen and the files can't show different numbers
 * (docs/decisions/0003-results-on-screen.md). This is the only module that
 * reads the sheets for the screen. It has no DOM and is tested in Node
 * (tests/screen-tables.test.ts).
 *
 * Rows are matched to DMUs by their position, never by name: names can be
 * repeated or look like a label.
 */
import { lpStatusText } from '../core/index.ts';
import { formatCell } from '../io/index.ts';
import type { OutputSheet, OutputValue, SheetSection } from '../io/index.ts';

export interface ScreenCell {
  value: OutputValue;
  /** A DMU name, which is shown as it is, also if it is a number. */
  kind?: 'name';
  /** Left by rounding: shown as 0 if six decimals don't show it. The value is still the one in the files. */
  noise?: true;
}

export interface ScreenHeading {
  text: string;
  /** The number of columns it is over. */
  span: number;
  /** Whether the column has numbers. */
  numeric: boolean;
}

export interface ScreenTable {
  /** One or two heading rows. */
  headings: ScreenHeading[][];
  /** Column 0 is the row's heading. */
  rows: (ScreenCell | null)[][];
  /** Lines above the headings, such as the super efficiency note. */
  notes: string[];
  /** Status words in the table, each once. */
  statuses: string[];
}

export interface ScreenTab {
  /** The sheet's name in the files. */
  sheet: string;
  label: string;
  /** The models to choose from; none on a tab about the whole run. */
  models: SheetSection[];
}

const LABELS: Record<string, string> = {
  EfficiencyScores: 'Efficiency',
  Peers: 'Peers',
  PeerCount: 'Peer count',
  InputOutputWeights: 'Weights',
  WeightedData: 'Weighted data',
  Targets: 'Targets',
  OnionRank: 'Onion rank',
  Parameters: 'Parameters',
};

const ORIENTATIONS: Record<SheetSection['orientation'], string> = {
  input: 'Input orientation',
  output: 'Output orientation',
  non: 'Non-oriented',
};

const NO_SCORE = 'The solver could not find a score for this DMU.';

/** What each status word means for the user. */
export const STATUS_MEANINGS: Record<string, string> = {
  [lpStatusText('infeasible')]: 'No score exists for this DMU with these settings.',
  [lpStatusText('unbounded')]: 'The model has no finite best solution with these settings, so there is no score to show.',
  [lpStatusText('infeasibleOrUnbounded')]: NO_SCORE,
  [lpStatusText('notSolved')]: NO_SCORE,
  [lpStatusText('error')]: NO_SCORE,
  [lpStatusText('negativeScore')]: NO_SCORE,
};

/** "CRS", or "CRS second phase". */
const shortLabel = (s: SheetSection) => (s.phase === 2 ? `${s.returnsToScale} second phase` : s.returnsToScale);

/** A model's name in the Model choice, such as "Input orientation, CRS". */
export const modelLabel = (section: SheetSection) => `${ORIENTATIONS[section.orientation]}, ${shortLabel(section)}`;

export function screenTabs(sheets: readonly OutputSheet[]): ScreenTab[] {
  return sheets.map((sheet) => ({
    sheet: sheet.name,
    label: LABELS[sheet.name] ?? sheet.name,
    // the Efficiency tab shows all models at once
    models: sheet.name === 'EfficiencyScores' ? [] : (sheet.sections ?? []),
  }));
}

/**
 * A cell as shown: as in the csv files, except that a number which six
 * decimals would show as 0 is written like 3.2e-7, unless it is rounding noise.
 */
export function screenText(cell: ScreenCell): string {
  const text = formatCell(cell.value, cell.kind);
  if (typeof cell.value !== 'number' || cell.kind === 'name' || !/^-?0\.000000$/.test(text)) return text;
  return cell.noise || Math.abs(cell.value) < 1e-15 ? formatCell(0) : cell.value.toExponential(1);
}

type Row = (ScreenCell | undefined)[];

/** The cells of the rows from `first` to `last`, by row (from 0 at `first`) and column. The last value written to a cell counts. */
function readRows(sheet: OutputSheet, first: number, last: number): (Row | undefined)[] {
  const rows: (Row | undefined)[] = Array.from({ length: last - first + 1 });
  for (const [r, c, value, kind] of sheet.writes) {
    if (r >= first && r <= last) (rows[r - first] ??= [])[c] = kind ? { value, kind } : { value };
  }
  return rows;
}

const isNumber = (cell: ScreenCell | null | undefined) => typeof cell?.value === 'number' && cell.kind !== 'name';
const textOf = (cell: ScreenCell | undefined) => (cell ? screenText(cell) : '');

/**
 * The status word of a row, if it has one instead of results: on the Peers
 * sheet in place of the first peer, on the others in the column after the name.
 */
function statusOf(sheet: string, row: Row): string | undefined {
  const cell = row[sheet === 'Peers' ? 2 : 1];
  if (typeof cell?.value !== 'string' || cell.kind === 'name') return undefined;
  // PeerCount has '-' for a DMU that isn't a peer, and Targets a category's name with its values after it
  if (sheet === 'PeerCount' && cell.value === '-') return undefined;
  if (sheet === 'Targets' && row[2]) return undefined;
  return cell.value;
}

/** A table of the headings and rows, without the rows and columns that have nothing in them. */
function tableOf(headings: Row, rows: (Row | undefined)[], notes: string[], statuses: Iterable<string>): ScreenTable {
  const filled = rows.filter((row) => row !== undefined);
  const width = filled.reduce((most, row) => Math.max(most, row.length), headings.length);
  const used: number[] = [];
  const numeric: boolean[] = [];
  for (let c = 0; c < width; c++) {
    if (!headings[c] && !filled.some((row) => row[c])) continue;
    used.push(c);
    numeric.push(c > 0 && filled.some((row) => isNumber(row[c])));
  }
  return {
    headings: [used.map((c, i) => ({ text: textOf(headings[c]), span: 1, numeric: numeric[i]! }))],
    rows: filled.map((row) => used.map((c) => row[c] ?? null)),
    notes,
    statuses: [...new Set(statuses)],
  };
}

/**
 * Marks the rounding noise in a row of the Targets sheet: a radial or
 * non-radial part, which are differences, below 1e-9 times the row's largest
 * number. Its original value, target and parts are all in the units of one
 * category. The original value is the user's own, and the target is a sum
 * without such noise. The other sheets have no such rows: there a tiny weight
 * beside a large one is real.
 */
function markNoise(row: Row): void {
  const numbers = (cells: Row) => cells.filter((cell) => isNumber(cell)) as { value: number; noise?: true }[];
  const largest = Math.max(...numbers(row.slice(2, 6)).map((cell) => Math.abs(cell.value)));
  if (!Number.isFinite(largest)) return;
  for (const cell of numbers(row.slice(4, 6))) if (Math.abs(cell.value) < 1e-9 * largest) cell.noise = true;
}

/** The results of one model on a sheet. */
export function modelTable(sheet: OutputSheet, section: SheetSection): ScreenTable {
  const all = readRows(sheet, section.firstRow, section.lastRow);
  const heading = section.headingRow - section.firstRow;
  let headings = all[heading] ?? [];
  let first = heading + 1;
  if (sheet.name === 'PeerCount') {
    // the peers are the headings; the row below them says only "DMU"
    headings = [{ value: 'DMU' }, ...headings.slice(1)];
    first++;
  }
  const rows = all.slice(first);
  if (sheet.name === 'Targets') for (const row of rows) if (row) markNoise(row);
  const notes = all.slice(1, heading).flatMap((row) => (row ? [textOf(row[0])] : []));
  return tableOf(headings, rows, notes, rows.flatMap((row) => (row && statusOf(sheet.name, row)) ?? []));
}

/** The parameters of the run, with its date and calculation time as notes. */
export function parametersTable(sheet: OutputSheet): ScreenTable {
  const last = sheet.writes.reduce((most, [r]) => Math.max(most, r), 0);
  const [date, time, headings, ...rows] = readRows(sheet, 0, last);
  const notes = [date, time].flatMap((row) => (row ? [row.map(textOf).join(' ')] : []));
  return tableOf(headings ?? [], rows, notes, []);
}

/** The returns to scale label of each DMU, from the Peers sheet, or null when the sections have none. */
function returnsToScaleLabels(peers: OutputSheet, sections: SheetSection[], dmus: number): (ScreenCell | null)[] | null {
  const LABEL = 4;
  const labels: (ScreenCell | null)[] = Array.from({ length: dmus }, () => null);
  let found = false;
  for (const section of sections) {
    const [headings, ...rows] = readRows(peers, section.headingRow, section.lastRow);
    if (!headings?.[LABEL]) continue;
    found = true;
    // a DMU's first row has its name, and its label unless the model has no solution for it
    let dmu = 0;
    for (const row of rows) {
      if (!row?.[0]) continue;
      labels[dmu] ??= row[LABEL] ?? null;
      dmu++;
    }
  }
  return found ? labels : null;
}

interface Column {
  above: string;
  heading: string;
  numeric: boolean;
  cells: (ScreenCell | null)[];
}

/** The scores of all models side by side, with a row for each DMU. */
export function efficiencyTable(sheets: readonly OutputSheet[]): ScreenTable {
  const sheet = sheets.find((s) => s.name === 'EfficiencyScores');
  const sections = sheet?.sections ?? [];
  const first = sections[0];
  if (!sheet || !first) return { headings: [], rows: [], notes: [], statuses: [] };
  const peers = sheets.find((s) => s.name === 'Peers');
  const orientations = [...new Set(sections.map((s) => s.orientation))];
  const read = (section: SheetSection) => readRows(sheet, section.headingRow, section.lastRow);
  const [headings = [], ...firstRows] = read(first);

  const statuses = new Set<string>();
  const columns: Column[] = [];
  for (const orientation of orientations) {
    for (const section of sections.filter((s) => s.orientation === orientation)) {
      const rows = read(section).slice(1);
      for (const row of rows) {
        const status = row && statusOf(sheet.name, row);
        if (status !== undefined) statuses.add(status);
      }
      columns.push({ above: ORIENTATIONS[orientation], heading: shortLabel(section), numeric: true, cells: rows.map((row) => row?.[1] ?? null) });
    }
  }
  const scores = columns.length;
  for (const orientation of orientations) {
    const labels = peers && returnsToScaleLabels(peers, (peers.sections ?? []).filter((s) => s.orientation === orientation), firstRows.length);
    // with one orientation, it is clear which one the labels are for
    if (labels) columns.push({ above: orientations.length > 1 ? ORIENTATIONS[orientation] : '', heading: 'Returns to scale', numeric: false, cells: labels });
  }
  // the categorical value and the missing values are the same for every model
  for (let c = 2; c < headings.length; c++) {
    const cells = firstRows.map((row) => row?.[c] ?? null);
    columns.push({ above: '', heading: textOf(headings[c]), numeric: cells.some(isNumber), cells });
  }

  const above: ScreenHeading[] = [{ text: '', span: 1, numeric: false }];
  columns.forEach((column, i) => {
    const previous = above.at(-1)!;
    // the labels of an orientation are not under the heading of its scores
    if (i > 0 && i !== scores && previous.text === column.above) previous.span++;
    else above.push({ text: column.above, span: 1, numeric: false });
  });
  return {
    headings: [
      above,
      [{ text: 'DMU', span: 1, numeric: false }, ...columns.map(({ heading, numeric }) => ({ text: heading, span: 1, numeric }))],
    ],
    rows: firstRows.map((row, d) => [row?.[0] ?? null, ...columns.map((column) => column.cells[d] ?? null)]),
    notes: [],
    statuses: [...statuses],
  };
}
