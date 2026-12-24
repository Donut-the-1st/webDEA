/**
 * Compares the solution files the page downloads with the files pyDEA's CLI
 * wrote for the same case (tests/reference/pydea/<case>/result.xlsx and
 * result/*.csv). Returns the differences as text, so a test can show all of
 * them at once; an empty list means the files match.
 *
 * The page runs with the categories in the parameters' order, not pyDEA's
 * hash order (docs/differences.md), so the rules are those of
 * tests/io-output.test.ts without its exact category order:
 * - Text cells and the layout (rows, cells, empty cells) must be the same.
 * - Run date and calculation time (Parameters sheet) are not compared, and
 *   OUTPUT_FILE is the case's own value where pyDEA's run wrote the
 *   reference set's file name.
 * - Envelopment and SBM: every number within SCORE_TOLERANCE, relative to the
 *   number's size above 1 (the order of the categories changes the last bits
 *   of some results). Each DMU's peers on the Peers sheet are compared as a
 *   set, because pyDEA lists them in hash order. In csv files a number may
 *   differ by one unit in the sixth decimal for the same reason.
 * - Radial multiplier (and envelopment where options.otherSolution says so):
 *   weights and lambdas can be another optimal solution, judged by the
 *   validity checks (tests/validity.test.ts). Scores and onion ranks are
 *   compared within SCORE_TOLERANCE; the other sheets must have pyDEA's
 *   layout, with numbers where pyDEA has numbers, the data values on the
 *   Targets sheet, and the Peers and PeerCount sheets the same DMUs and
 *   efficient DMUs.
 * - csv files: pyDEA writes the platform's line ends (\r\n on Windows),
 *   webDEA writes \n (docs/differences.md); lines are compared without them.
 * - csv files: both programs start them with the UTF-8 byte order mark. A
 *   file without it is reported; read the bytes with decodeCsv, which keeps it.
 */
import type { XlsxCell } from '../tests/io-reference.ts';

export const SCORE_TOLERANCE = 1e-9;

const UTF8_MARK = '\uFEFF';

/** A csv file's text with its byte order mark, which TextDecoder drops by default. */
export function decodeCsv(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
}

export interface Sheet {
  sheet: string;
  data: XlsxCell[][];
}

/** Rows of cells as read back from an xlsx file, trailing empty cells and rows dropped. */
export function trimRows(rows: XlsxCell[][]): XlsxCell[][] {
  const out = rows.map((row) => {
    const r = [...row];
    while (r.length && (r[r.length - 1] === null || r[r.length - 1] === undefined)) r.pop();
    return r.map((c) => (c === undefined ? null : c));
  });
  while (out.length && out[out.length - 1]!.length === 0) out.pop();
  return out;
}

function close(got: number, want: number, tolerance: number): boolean {
  if (got === want) return true;
  if (!Number.isFinite(got) || !Number.isFinite(want)) return false;
  return Math.abs(got - want) <= tolerance * Math.max(1, Math.abs(want));
}

const show = (v: unknown) => (typeof v === 'string' ? JSON.stringify(v) : String(v));

/**
 * The Peers sheet as one entry per DMU: its row, its peers with their lambdas
 * and its returns-to-scale label. Model labels and headers are entries of
 * their own.
 */
interface PeerBlock {
  head: XlsxCell[];
  peers: Map<string, XlsxCell>;
  rts: XlsxCell;
}

function peerBlocks(rows: XlsxCell[][]): PeerBlock[] {
  const blocks: PeerBlock[] = [];
  let current: PeerBlock | undefined;
  for (const row of rows) {
    if (row.length === 0) continue;
    const [dmu, , peer, lambda, rts] = row;
    if (dmu !== null && (peer === undefined || peer === null)) {
      // a model label, a header or a DMU without peers
      blocks.push((current = { head: row, peers: new Map(), rts: null }));
      current = undefined;
      continue;
    }
    if (dmu !== null && dmu !== undefined) blocks.push((current = { head: [dmu], peers: new Map(), rts: null }));
    if (!current) {
      blocks.push((current = { head: [], peers: new Map(), rts: null }));
    }
    current.peers.set(String(peer), lambda ?? null);
    if (rts !== undefined && rts !== null) current.rts = rts;
  }
  return blocks;
}

function comparePeers(got: XlsxCell[][], want: XlsxCell[][], label: string, numbers: boolean, out: string[]): void {
  const g = peerBlocks(got);
  const w = peerBlocks(want);
  if (g.length !== w.length) {
    out.push(`${label}: ${g.length} entries, pyDEA has ${w.length}`);
    return;
  }
  g.forEach((gb, i) => {
    const wb = w[i]!;
    const where = `${label} entry ${i + 1} (${show(wb.head[0])})`;
    if (JSON.stringify(gb.head) !== JSON.stringify(wb.head)) out.push(`${where}: ${JSON.stringify(gb.head)} vs ${JSON.stringify(wb.head)}`);
    if (gb.rts !== wb.rts) out.push(`${where}: label ${show(gb.rts)} vs ${show(wb.rts)}`);
    const gp = [...gb.peers.keys()].sort();
    const wp = [...wb.peers.keys()].sort();
    if (JSON.stringify(gp) !== JSON.stringify(wp)) {
      out.push(`${where}: peers ${gp.join(', ')} vs ${wp.join(', ')}`);
      return;
    }
    if (!numbers) return;
    for (const p of wp) {
      const gl = gb.peers.get(p)!;
      const wl = wb.peers.get(p)!;
      if (typeof wl === 'number' ? typeof gl !== 'number' || !close(gl, wl, SCORE_TOLERANCE) : gl !== wl) {
        out.push(`${where}: lambda of ${p} ${show(gl)} vs ${show(wl)}`);
      }
    }
  });
}

/**
 * A sheet's rows with the categories in name order, so that two files with
 * the categories in different orders compare cell by cell: the category
 * columns of InputOutputWeights and WeightedData (each block starts with a
 * header row 'DMU', 'Efficiency', categories...), and the category rows of
 * each DMU on the Targets sheet (the first column holds the DMU's name and
 * score in the block's first two rows, so it stays in place).
 */
export function inCategoryNameOrder<T>(sheet: string, rows: T[][], kind: (v: T | undefined) => 'empty' | 'text' | 'number' = xlsxKind as never): T[][] {
  const key = (v: T | undefined) => String(v);
  const byKey = (a: T | undefined, b: T | undefined) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
  if (sheet === 'InputOutputWeights' || sheet === 'WeightedData') {
    let order: number[] | undefined;
    return rows.map((row) => {
      if (key(row[0]) === 'DMU' && key(row[1]) === 'Efficiency') {
        const columns = row.slice(2).map((_, i) => i + 2);
        order = [0, 1, ...columns.sort((a, b) => byKey(row[a], row[b]) || a - b)];
      } else if (row.every((v) => kind(v) === 'empty') || (row.length === 1 && kind(row[0]) === 'text')) {
        // an empty row or a model label ends the block
        order = undefined;
      }
      return order && row.length > 1 ? order.map((c) => row[c]!) : row;
    });
  }
  if (sheet === 'Targets') {
    const out: T[][] = [];
    let block: T[][] = [];
    const flush = () => {
      // column A and the categorical value after Non-radial belong to the row, not the category
      const rest = block.map((r) => r.slice(1, 6)).sort((a, b) => byKey(a[0], b[0]));
      block.forEach((r, i) => out.push([r[0]!, ...rest[i]!, ...r.slice(6)]));
      block = [];
    };
    for (const row of rows) {
      // a category row has the category's name in column B and its value after it, a number or "missing"
      const categoryRow = row.length >= 3 && kind(row[1]) === 'text' && key(row[1]) !== 'Category' && (kind(row[2]) === 'number' || key(row[2]) === 'missing');
      if (!categoryRow) {
        flush();
        out.push(row);
        continue;
      }
      // a DMU's block starts with its name in column A, after another DMU's
      // rows (column A holds the name and the score, every DMU has at least two categories)
      if (block.length >= 2 && kind(row[0]) !== 'empty') flush();
      block.push(row);
    }
    flush();
    return out;
  }
  return rows;
}

function xlsxKind(v: XlsxCell | undefined): 'empty' | 'text' | 'number' {
  return v === null || v === undefined ? 'empty' : typeof v === 'number' ? 'number' : 'text';
}

/** A csv cell as pyDEA's writer prints it: empty, a '%.6f' number (or inf, nan), or text. */
function csvKind(v: string | undefined): 'empty' | 'text' | 'number' {
  return v === undefined || v === '' ? 'empty' : CSV_NUMBER.test(v) ? 'number' : 'text';
}

/** Parameters whose value is a list of categories. */
const LIST_PARAMETERS = new Set(['INPUT_CATEGORIES', 'OUTPUT_CATEGORIES', 'NON_DISCRETIONARY_CATEGORIES', 'WEAKLY_DISPOSAL_CATEGORIES', 'RETURN_TO_SCALE']);

/**
 * A parameter's value as pyDEA's GUI holds it after loading the parameters
 * file, which is what the page writes on the Parameters sheet (the reference
 * set comes from pyDEA's CLI, which writes the file's values unchanged).
 * From pyDEA's GUI code (options_frame_gui.py, categories_checkbox_gui.py):
 * - lists are rewritten by the check boxes, in Python set order and joined
 *   by ';' (webDEA keeps the parameter's order, docs/differences.md), so they
 *   are compared as sets; RETURN_TO_SCALE 'both' checks CRS and VRS;
 * - an empty MODEL_TYPE (older files) selects radial, and a DEA_FORM or
 *   ORIENTATION the radio buttons don't have selects the first one;
 * - MISSING_VALUES is one of its two values: an empty or invalid one selects
 *   'leave out';
 * - a MULTIPLIER_MODEL_TOLERANCE that is not a non-negative number becomes 0.
 * Numbers are compared as numbers (the page and pyDEA's CLI can spell the
 * same one differently, such as "0" and "0.0").
 */
export function guiParameter(name: string, value: string): string {
  const text = value.trim();
  if (LIST_PARAMETERS.has(name)) {
    const items = text.split(';').map((v) => v.trim()).filter(Boolean);
    if (name === 'RETURN_TO_SCALE' && items.length === 1 && items[0] === 'both') return 'CRS;VRS';
    return [...new Set(items)].sort().join(';');
  }
  if (name === 'MISSING_VALUES') return text.toLowerCase() === 'dummy values' ? 'dummy values' : 'leave out';
  if (name === 'MODEL_TYPE' && text === '') return 'radial';
  // a value the radio buttons don't have selects the first one, with a warning
  if (name === 'DEA_FORM' && !['env', 'multi'].includes(text)) return 'env';
  if (name === 'ORIENTATION' && !['input', 'output', 'both', 'non'].includes(text)) return 'input';
  if (name === 'MULTIPLIER_MODEL_TOLERANCE' && !(Number(text) >= 0 && text !== '')) return '0';
  if (text !== '' && Number.isFinite(Number(text))) return String(Number(text));
  return text;
}

function parameterRows(rows: XlsxCell[][], outputFile: string): XlsxCell[][] {
  // rows 1 and 2 hold the run date and calculation time, row 3 the header
  return rows.slice(2).map((r, i) => {
    if (i === 0 || typeof r[0] !== 'string') return r;
    const value = r[0] === 'OUTPUT_FILE' ? outputFile : r[1] === null || r[1] === undefined ? '' : String(r[1]);
    return [r[0], guiParameter(r[0], value)];
  });
}

export interface CompareOptions {
  /**
   * Weights and lambdas may be another optimal solution, judged by validity
   * checks rather than compared: always for the radial multiplier form
   * (pyDEA's DMU rows follow hash order), and for envelopment when the
   * categories are in another order than pyDEA's and the LPs are degenerate.
   * Then the sheets that depend on them are compared by layout.
   */
  otherSolution: boolean;
  /** The case's OUTPUT_FILE, which the page writes where pyDEA's run wrote the reference set's file name. */
  outputFile: string;
  /** The number of DMUs, for the rounding bound of the targets. */
  dmus: number;
}

const SCORE_SHEETS = new Set(['EfficiencyScores', 'OnionRank']);

export function compareXlsx(got: Sheet[], want: Sheet[], options: CompareOptions): string[] {
  const out: string[] = [];
  const names = (s: Sheet[]) => s.map((x) => x.sheet).join(', ');
  if (names(got) !== names(want)) return [`sheets ${names(got)} vs ${names(want)}`];
  got.forEach((sheet, s) => {
    const label = sheet.sheet;
    let gotRows = trimRows(sheet.data);
    let wantRows = trimRows(want[s]!.data);
    if (label === 'Parameters') {
      gotRows = parameterRows(gotRows, options.outputFile);
      wantRows = parameterRows(wantRows, options.outputFile);
    }
    gotRows = inCategoryNameOrder(label, gotRows);
    wantRows = inCategoryNameOrder(label, wantRows);
    if (label === 'Peers' || (options.otherSolution && label === 'PeerCount')) {
      if (options.otherSolution) {
        const firsts = (rows: XlsxCell[][]) => rows.filter((r) => r.length && r[0] !== null).map((r) => r[0]);
        if (JSON.stringify(firsts(gotRows)) !== JSON.stringify(firsts(wantRows))) out.push(`${label}: the DMUs in column A differ from pyDEA's`);
        const efficient = (rows: XlsxCell[][]) => JSON.stringify(rows.filter((r) => r[0] === 'Efficient Peers'));
        if (efficient(gotRows) !== efficient(wantRows)) out.push(`${label}: the efficient peers differ from pyDEA's`);
      } else {
        comparePeers(gotRows, wantRows, label, true, out);
      }
      return;
    }
    const layoutOnly = options.otherSolution && !SCORE_SHEETS.has(label) && label !== 'Parameters';
    if (gotRows.length !== wantRows.length) {
      out.push(`${label}: ${gotRows.length} rows, pyDEA has ${wantRows.length}`);
      return;
    }
    gotRows.forEach((gotRow, r) => {
      const wantRow = wantRows[r]!;
      if (gotRow.length !== wantRow.length) {
        out.push(`${label} row ${r + 1}: ${gotRow.length} cells, pyDEA has ${wantRow.length}`);
        return;
      }
      gotRow.forEach((cell, c) => {
        const wantCell = wantRow[c]!;
        const where = `${label} row ${r + 1} column ${c + 1}: ${show(cell)} vs ${show(wantCell)}`;
        if (typeof wantCell !== 'number') {
          if (cell !== wantCell) out.push(where);
        } else if (typeof cell !== 'number') {
          out.push(where);
        } else if (!layoutOnly && label === 'Targets' && (c === 3 || c === 5) && typeof gotRow[1] === 'string') {
          // Target and Non-radial: a sum of lambda times value over the DMU's
          // peers, which pyDEA takes in hash order (docs/differences.md), so
          // within n·ε of the target as in tests/io-output.test.ts, plus the
          // rounding of target - original - radial for Non-radial
          const [, , original, target, radial] = gotRow as number[];
          const bound = 4 * options.dmus * Number.EPSILON * (Math.abs(target!) + Math.abs(original!) + Math.abs(radial!));
          if (!close(cell, wantCell, SCORE_TOLERANCE) && !(Math.abs(cell - wantCell) <= bound)) out.push(where);
        } else if (!layoutOnly && !close(cell, wantCell, SCORE_TOLERANCE)) {
          out.push(where);
        } else if (layoutOnly && label === 'Targets' && c === 2 && typeof gotRow[1] === 'string' && cell !== wantCell) {
          // the data values on the Targets sheet don't depend on the solution
          out.push(where);
        }
      });
    });
  });
  return out;
}

/** A '%.6f' number as pyDEA's csv writer prints it, or inf and nan. */
const CSV_NUMBER = /^-?\d+\.\d{6}$|^-?inf$|^nan$/;

/** The csv lines of the Peers sheet as the rows of the xlsx sheet (a further peer's line starts with ','). */
function peerCsvRows(lines: string[]): XlsxCell[][] {
  return lines.map((l) => {
    if (l === '') return [];
    const parts = l.split(',');
    const num = (v: string | undefined) => (v !== undefined && CSV_NUMBER.test(v) ? Number(v) : (v ?? null));
    if (l.startsWith(',')) return [null, null, parts[1]!, num(parts[2]), ...(parts[3] ? [parts[3]] : [])];
    return parts.length >= 3 ? [parts[0]!, null, parts[1]!, num(parts[2]), ...(parts[3] ? [parts[3]] : [])] : parts;
  });
}

export function compareCsv(got: Map<string, string>, want: Map<string, string>, options: CompareOptions): string[] {
  const out: string[] = [];
  const names = (m: Map<string, string>) => [...m.keys()].sort().join(', ');
  if (names(got) !== names(want)) return [`csv files ${names(got)} vs ${names(want)}`];
  for (const [name, wantText] of want) {
    const label = `${name}.csv`;
    const gotText = got.get(name)!;
    if (!gotText.startsWith(UTF8_MARK)) out.push(`${label}: no UTF-8 marker`);
    if (!wantText.startsWith(UTF8_MARK)) out.push(`${label}: pyDEA's file has no UTF-8 marker`);
    if (gotText.startsWith(UTF8_MARK + UTF8_MARK)) out.push(`${label}: a second UTF-8 marker`);
    if (wantText.startsWith(UTF8_MARK + UTF8_MARK)) out.push(`${label}: pyDEA's file has a second UTF-8 marker`);
    // reported above, so the lines are compared without any
    const lines = (text: string) => text.replace(/^\uFEFF+/, '').split(/\r?\n/);
    let g = lines(gotText);
    let w = lines(wantText);
    if (name === 'Parameters') {
      // the first three lines hold an empty line, the run date and the calculation time
      const fix = (lines: string[]) =>
        lines.slice(3).map((l, i) => {
          const comma = l.indexOf(',');
          if (i === 0 || comma < 0) return l;
          const key = l.slice(0, comma);
          return `${key},${guiParameter(key, key === 'OUTPUT_FILE' ? options.outputFile : l.slice(comma + 1))}`;
        });
      g = fix(g);
      w = fix(w);
    }
    if (name === 'Peers' || (options.otherSolution && name === 'PeerCount')) {
      if (options.otherSolution) {
        const firsts = (lines: string[]) => lines.filter((l) => l !== '' && !l.startsWith(',')).map((l) => l.split(',')[0]).join('\n');
        if (firsts(g) !== firsts(w)) out.push(`${label}: the DMUs in the first column differ from pyDEA's`);
        const efficient = (lines: string[]) => lines.filter((l) => l === 'Efficient Peers' || l.startsWith('Efficient Peers,')).join('\n');
        if (efficient(g) !== efficient(w)) out.push(`${label}: the efficient peers differ from pyDEA's`);
      } else {
        // as in the xlsx file; a lambda printed with 6 decimals may differ by one unit
        const before = out.length;
        comparePeers(peerCsvRows(g), peerCsvRows(w), label, false, out);
        if (out.length === before) {
          const gb = peerBlocks(peerCsvRows(g));
          const wb = peerBlocks(peerCsvRows(w));
          gb.forEach((b, i) => {
            for (const [p, wl] of wb[i]!.peers) {
              const gl = b.peers.get(p);
              if (typeof wl === 'number' ? typeof gl !== 'number' || Math.abs(gl - wl) > 1.000001e-6 : gl !== wl) {
                out.push(`${label} entry ${i + 1}: lambda of ${p} ${show(gl)} vs ${show(wl)}`);
              }
            }
          });
        }
      }
      continue;
    }
    if (name === 'InputOutputWeights' || name === 'WeightedData' || name === 'Targets') {
      const order = (lines: string[]) => inCategoryNameOrder(name, lines.map((l) => l.split(',')), csvKind).map((r) => r.join(','));
      g = order(g);
      w = order(w);
    }
    const layoutOnly = options.otherSolution && !SCORE_SHEETS.has(name) && name !== 'Parameters';
    if (g.length !== w.length) {
      out.push(`${label}: ${g.length} lines, pyDEA has ${w.length}`);
      continue;
    }
    g.forEach((line, i) => {
      if (line === w[i]) return;
      const gc = line.split(',');
      const wc = w[i]!.split(',');
      const where = `${label} line ${i + 1}: ${line} vs ${w[i]}`;
      if (gc.length !== wc.length) {
        out.push(where);
        return;
      }
      const bad = gc.some((v, c) => {
        const e = wc[c]!;
        if (v === e) return false;
        if (!CSV_NUMBER.test(e) || !CSV_NUMBER.test(v)) return true;
        if (layoutOnly) return false;
        // one unit in the sixth decimal: a number within SCORE_TOLERANCE can round either way
        return !(Math.abs(Number(v) - Number(e)) <= 1.000001e-6);
      });
      if (bad) out.push(where);
    });
  }
  return out;
}
