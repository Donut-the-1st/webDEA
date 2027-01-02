/**
 * webDEA's solution files against pyDEA's (tests/reference/pydea/<case>/
 * result.xlsx and result/*.csv), for every solved case of the reference set.
 * Each case is read from its data file, run with pyDEA's category order and
 * written with the parameters pyDEA wrote.
 *
 * Expected differences (docs/differences.md):
 * - The run date and calculation time on the Parameters sheet.
 * - The order of a DMU's peers on the Peers sheet: pyDEA's follows Python's
 *   string hashing, webDEA's the file. Each DMU's peers are compared as a set.
 * - Targets are sums over the peers, taken in that order, so the Target and
 *   Non-radial columns can differ in the last bits. They are compared within
 *   a rounding-error bound for a sum of that many terms, and in the csv files
 *   within one unit of the sixth decimal.
 * - Multiplier cases: pyDEA's LP rows follow Python's set order, so weights
 *   and lambdas can be another optimal solution (judged by
 *   tests/validity.test.ts). Only the sheets that don't depend on them are
 *   compared value by value. The others must have pyDEA's layout: the same
 *   rows, text and empty cells, numbers where pyDEA has numbers, the data
 *   values on the Targets sheet, and on the Peers and PeerCount sheets the
 *   same DMUs and the same peers with a column. Every case's xlsx cells are also checked
 *   against the sheets written from webDEA's own run, so its numbers are
 *   written as computed.
 */
import { unzipSync } from 'fflate';
import { roundSignificant } from '../src/core/pyformat.ts';
import readXlsxFile from 'read-excel-file/universal-single-thread';
import { beforeAll, describe, expect, test } from 'vitest';
import { makeParameters, runDea } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import type { RunOutcome } from '../src/core/index.ts';
import { readDataFile, sheetCells, sheetsToCsvZip, sheetsToXlsx, sheetToCsv, solutionSheets, tableToData } from '../src/io/index.ts';
import type { InputData, OutputSheet } from '../src/io/index.ts';
import { categoryOrder, isErrorCase, loadReference, referenceCases } from './reference.ts';
import { decodeCsv } from '../e2e/compare-output.ts';
import { caseInput, pydeaCsvFiles, pydeaXlsx, writtenParameters } from './io-reference.ts';
import type { XlsxCell } from './io-reference.ts';

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
});

const solvedCases = referenceCases().filter((c) => !isErrorCase(c));
const RUN_DATE = new Date(2026, 11, 19, 6, 0, 16);
const EPSILON = Number.EPSILON;
const SCORE_TOLERANCE = 1e-9;

interface CaseOutput {
  input: InputData;
  outcome: RunOutcome;
  xlsx: OutputSheet[];
  csv: OutputSheet[];
}

async function caseOutput(name: string): Promise<CaseOutput> {
  const reference = loadReference(name);
  const input = await caseInput(name);
  const outcome = runDea(highs, input.data, reference.parameters, { categoryOrder: categoryOrder(reference) });
  const sheets = (format: 'xlsx' | 'csv') =>
    solutionSheets({ outcome, input, params: writtenParameters(reference, format), runDate: RUN_DATE, seconds: 0.044896 });
  return { input, outcome, xlsx: sheets('xlsx'), csv: sheets('csv') };
}

/** Rows of cells as read back from an xlsx file, trailing empty cells dropped. */
function trimRows(rows: XlsxCell[][]): XlsxCell[][] {
  const out = rows.map((row) => {
    const r = [...row];
    while (r.length && r[r.length - 1] === null) r.pop();
    return r;
  });
  while (out.length && out[out.length - 1]!.length === 0) out.pop();
  return out;
}

/** A sheet's rows split into one block per DMU on the Peers sheet: the first line has the DMU name. */
function peerBlocks(rows: XlsxCell[][]): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let classification: XlsxCell = null;
  const flush = () => {
    if (current.length) blocks.push(`${current.sort().join(' | ')} ${String(classification)}`);
    current = [];
    classification = null;
  };
  for (const row of rows) {
    if (row.length === 0) continue;
    if (row[0] !== null) flush();
    const [dmu, , peer, lambda, rts] = row;
    if (dmu !== null && peer === undefined) {
      // a model label, a header or a DMU without peers
      blocks.push(JSON.stringify(row));
      continue;
    }
    if (dmu !== null) current.push(`dmu ${String(dmu)}`);
    current.push(`${String(peer)}=${String(lambda)}`);
    if (rts !== undefined && rts !== null) classification = rts;
  }
  flush();
  return blocks;
}

function sameNumber(got: XlsxCell, want: XlsxCell): boolean {
  return typeof got === 'number' && typeof want === 'number' && (got === want || (got === 0 && want === 0));
}

/** Each model sheet's sections mark the rows of each model's label, heading and values. */
function checkSections(sheets: OutputSheet[], outcome: RunOutcome): void {
  for (const sheet of sheets) {
    if (sheet.name === 'Parameters') {
      expect(sheet.sections).toBeUndefined();
      continue;
    }
    // nothing is written on OnionRank for a second phase
    const models = outcome.models.filter((m) => sheet.name !== 'OnionRank' || m.phase === 1);
    const identity = (m: { model: string; orientation: string; returnsToScale: string; phase: number }) =>
      [m.model, m.orientation, m.returnsToScale, m.phase];
    expect(sheet.sections!.map(identity), sheet.name).toEqual(models.map(identity));
    const cells = sheetCells(sheet);
    const covered = new Set<number>();
    let end = -1;
    for (const s of sheet.sections!) {
      const where = `${sheet.name}, ${s.model}`;
      expect(s.firstRow, where).toBeGreaterThan(end);
      expect(s.headingRow, where).toBeGreaterThan(s.firstRow);
      expect(s.lastRow, where).toBeGreaterThan(s.headingRow);
      expect(cells.get(s.firstRow)!.get(0), where).toBe(s.model);
      expect(cells.get(s.headingRow)!.get(0), where).toBe(sheet.name === 'PeerCount' ? 'Peers' : 'DMU');
      expect(cells.has(s.lastRow), where).toBe(true);
      for (let r = s.firstRow; r <= s.lastRow; r++) covered.add(r);
      end = s.lastRow;
    }
    expect([...cells.keys()].filter((r) => !covered.has(r)), `${sheet.name} rows outside the sections`).toEqual([]);
  }
}

/** The files' bytes: of the xlsx file its parts, because the zip holds the time it was written. */
async function fileBytes(sheets: OutputSheet[]) {
  return { xlsx: unzipSync(await sheetsToXlsx(sheets)), csv: sheetsToCsvZip(sheets, 'result') };
}

const withoutSections = (sheets: OutputSheet[]) => sheets.map(({ name, writes }) => ({ name, writes }));

describe.each(solvedCases)('%s', (name) => {
  const reference = loadReference(name);
  const multiplier = reference.parameters.DEA_FORM === 'multi' && reference.parameters.MODEL_TYPE.trim() !== 'SBM';
  let output: CaseOutput;
  beforeAll(async () => {
    output = await caseOutput(name);
  }, 120_000);

  test('the sheets mark the rows of each model', () => {
    checkSections(output.xlsx, output.outcome);
    checkSections(output.csv, output.outcome);
  });

  test('the sections don\'t change the files', async () => {
    expect(await fileBytes(output.xlsx)).toEqual(await fileBytes(withoutSections(output.xlsx)));
    expect(await fileBytes(output.csv)).toEqual(await fileBytes(withoutSections(output.csv)));
  });

  test('the xlsx file has pyDEA\'s sheets and cells', async () => {
    const got = await readXlsxFile(await sheetsToXlsx(output.xlsx), { trim: false });
    const want = await pydeaXlsx(name);
    expect(got.map((s) => s.sheet)).toEqual(want.map((s) => s.sheet));
    // the file holds the sheets written from webDEA's run (numbers to 16 digits, -0 as 0, nan, inf and empty text as empty cells)
    got.forEach((sheet, s) => {
      const written: XlsxCell[][] = [];
      for (const [r, cells] of sheetCells(output.xlsx[s]!)) {
        for (const [c, value] of cells) {
          (written[r] ??= [])[c] = typeof value === 'number' ? (Number.isFinite(value) ? roundSignificant(value, 16) + 0 : null) : value === '' ? null : value;
        }
      }
      const rows = Array.from({ length: written.length }, (_, r) => Array.from({ length: written[r]?.length ?? 0 }, (_, c) => written[r]![c] ?? null));
      expect(trimRows(sheet.data), `${sheet.sheet} as written`).toEqual(trimRows(rows));
    });
    const values = output.input.data.values;
    got.forEach((sheet, s) => {
      const gotRows = trimRows(sheet.data);
      const wantRows = trimRows(want[s]!.data);
      const label = `${sheet.sheet}`;
      if (sheet.sheet === 'Parameters') {
        // the run date and calculation time differ on every run
        expect(gotRows.slice(2), label).toEqual(wantRows.slice(2));
        return;
      }
      if (multiplier && (sheet.sheet === 'Peers' || sheet.sheet === 'PeerCount')) {
        // the peers, and so which DMUs a row counts, can differ with the
        // lambdas: the same DMUs and labels in order, and the same peers with a column
        const firsts = (rows: XlsxCell[][]) => rows.filter((r) => r.length && r[0] !== null).map((r) => r[0]);
        expect(firsts(gotRows), label).toEqual(firsts(wantRows));
        const columns = (rows: XlsxCell[][]) => rows.filter((r) => r[0] === 'Peers');
        expect(columns(gotRows), label).toEqual(columns(wantRows));
        return;
      }
      if (multiplier && !['EfficiencyScores', 'OnionRank'].includes(sheet.sheet)) {
        // weights and lambdas can be another optimal solution: pyDEA's layout,
        // with numbers where pyDEA has numbers
        expect(gotRows.length, `${label} rows`).toBe(wantRows.length);
        gotRows.forEach((gotRow, r) => {
          const wantRow = wantRows[r]!;
          expect(gotRow.length, `${label} row ${r + 1} length`).toBe(wantRow.length);
          gotRow.forEach((cell, c) => {
            const wantCell = wantRow[c]!;
            const where = `${label} row ${r + 1} column ${c + 1}: ${String(cell)} vs ${String(wantCell)}`;
            if (typeof wantCell !== 'number') expect(cell, where).toEqual(wantCell);
            else if (sheet.sheet === 'Targets' && c === 2 && typeof gotRow[1] === 'string') expect(cell, where).toBe(wantCell);
            else expect(typeof cell, where).toBe('number');
          });
        });
        return;
      }
      if (sheet.sheet === 'Peers') {
        expect(peerBlocks(gotRows), label).toEqual(peerBlocks(wantRows));
        return;
      }
      expect(gotRows.length, `${label} rows`).toBe(wantRows.length);
      gotRows.forEach((gotRow, r) => {
        const wantRow = wantRows[r]!;
        expect(gotRow.length, `${label} row ${r + 1} length`).toBe(wantRow.length);
        gotRow.forEach((cell, c) => {
          const wantCell = wantRow[c]!;
          const where = `${label} row ${r + 1} column ${c + 1}: ${String(cell)} vs ${String(wantCell)}`;
          if (sheet.sheet === 'Targets' && (c === 3 || c === 5) && typeof wantCell === 'number' && typeof gotRow[1] === 'string') {
            // a sum of non-negative terms (lambda times value) over the DMU's
            // peers in another order: within n·ε of the target, plus the
            // rounding of target - original - radial for the Non-radial column
            const [, , original, target, radial] = gotRow as number[];
            const bound = 4 * values.length * EPSILON * (Math.abs(target!) + Math.abs(original!) + Math.abs(radial!));
            expect(typeof cell, where).toBe('number');
            expect(Math.abs((cell as number) - wantCell), where).toBeLessThanOrEqual(bound);
          } else if (typeof wantCell === 'number' && multiplier) {
            // multiplier scores match pyDEA's within the reference tolerance
            expect(typeof cell, where).toBe('number');
            expect(Math.abs((cell as number) - wantCell), where).toBeLessThanOrEqual(SCORE_TOLERANCE);
          } else if (typeof wantCell === 'number') {
            expect(sameNumber(cell, wantCell), where).toBe(true);
          } else {
            expect(cell, where).toEqual(wantCell);
          }
        });
      });
    });
  });

  test('the csv files have pyDEA\'s text', () => {
    const want = pydeaCsvFiles(name);
    const zip = unzipSync(sheetsToCsvZip(output.csv, 'result'));
    expect(Object.keys(zip).sort()).toEqual([...want.keys()].map((s) => `result/${s}.csv`).sort());
    for (const sheet of output.csv) {
      const label = `${sheet.name}.csv`;
      // both programs' files start with the UTF-8 marker, compared apart from the lines
      const gotText = decodeCsv(zip[`result/${sheet.name}.csv`]!);
      expect(gotText).toBe(`\uFEFF${sheetToCsv(sheet)}`);
      const wantText = want.get(sheet.name)!;
      expect(wantText.startsWith('\uFEFF'), label).toBe(true);
      const got = gotText.slice(1).split('\n');
      const exp = wantText.slice(1).split('\n');
      if (sheet.name === 'Parameters') {
        expect(got[0], label).toBe('');
        expect(got[1], label).toBe('Run date and time:,Sat Dec 19 06:00:16 2026');
        expect(got[2], label).toBe('Calculation time:,0.044896 seconds');
        expect(got.slice(3), label).toEqual(exp.slice(3));
        continue;
      }
      if (multiplier && (sheet.name === 'Peers' || sheet.name === 'PeerCount')) {
        // as in the xlsx file (a further peer's line starts with ',')
        const firsts = (lines: string[]) => lines.filter((l) => l !== '' && !l.startsWith(',')).map((l) => l.split(',')[0]);
        expect(firsts(got), label).toEqual(firsts(exp));
        const columns = (lines: string[]) => lines.filter((l) => l.startsWith('Peers,') || l === 'Peers');
        expect(columns(got), label).toEqual(columns(exp));
        continue;
      }
      if (multiplier && sheet.name !== 'EfficiencyScores' && sheet.name !== 'OnionRank') {
        // pyDEA's layout: the same text, and a '%.6f' number where pyDEA has one
        const number = /^-?\d+\.\d{6}$|^-?inf$|^nan$/;
        expect(got.length, label).toBe(exp.length);
        got.forEach((line, i) => {
          const g = line.split(',');
          const e = exp[i]!.split(',');
          const where = `${label} line ${i}: ${line} vs ${exp[i]}`;
          expect(g.length, where).toBe(e.length);
          g.forEach((v, c) => {
            if (number.test(e[c]!)) expect(v, where).toMatch(number);
            else expect(v, where).toBe(e[c]);
          });
        });
        continue;
      }
      if (sheet.name === 'Peers') {
        // the csv lines as the xlsx rows they come from: a line that starts
        // with ',' is a further peer of the DMU above, [null, null, peer, lambda]
        const cells = (lines: string[]) =>
          lines.map((l) => {
            if (l === '') return [];
            const parts = l.split(',');
            if (l.startsWith(',')) return [null, null, parts[1]!, parts[2]!, ...(parts[3] ? [parts[3]] : [])];
            return parts.length >= 3 ? [parts[0]!, null, parts[1]!, parts[2]!, ...(parts[3] ? [parts[3]] : [])] : parts;
          });
        expect(peerBlocks(cells(got)), label).toEqual(peerBlocks(cells(exp)));
        continue;
      }
      expect(got.length, label).toBe(exp.length);
      got.forEach((line, i) => {
        if (line === exp[i]) return;
        // Targets: the Target and Non-radial columns may differ by one unit in the last decimal (see above)
        const g = line.split(',');
        const e = exp[i]!.split(',');
        expect(sheet.name, `${label} line ${i}: ${line} vs ${exp[i]}`).toBe('Targets');
        expect(g.length, `${label} line ${i}`).toBe(e.length);
        g.forEach((v, c) => {
          if (v === e[c]) return;
          expect([3, 4].includes(c) || c === 5, `${label} line ${i}: ${line} vs ${exp[i]}`).toBe(true);
          expect(Math.abs(Number(v) - Number(e[c])), `${label} line ${i}: ${line} vs ${exp[i]}`).toBeLessThanOrEqual(1.000001e-6);
        });
      });
    }
  });
});

// All three score 1, so a DMU can have itself or C as its peer. The first
// phase takes any of these, the second the one with the largest slacks: C.
test.each([
  { rows: ['A,1,5', 'B,1,4', 'C,1,6'], names: ['A', 'B', 'C'], twoPhase: 'yes', counts: [[2, 0, 1], [0, 0, 3]] },
  { rows: ['C,1,6', 'A,1,5', 'B,1,4'], names: ['C', 'A', 'B'], twoPhase: '', counts: [[3, 0, 0]] },
])('each peer count is under its DMU ($names)', async ({ rows, names, twoPhase, counts }) => {
  const text = ['DMU,I1,O1', ...rows, ''].join('\n');
  const input = tableToData(await readDataFile('data.csv', new TextEncoder().encode(text)));
  const params = makeParameters({
    INPUT_CATEGORIES: 'I1',
    OUTPUT_CATEGORIES: 'O1',
    DEA_FORM: 'env',
    RETURN_TO_SCALE: 'VRS',
    ORIENTATION: 'input',
    MAXIMIZE_SLACKS: twoPhase,
    OUTPUT_FILE: 'out.xlsx',
  });
  const outcome = runDea(highs, input.data, params);
  const sheets = solutionSheets({ outcome, input, params, runDate: RUN_DATE, seconds: 0 });
  const book = await readXlsxFile(await sheetsToXlsx(sheets), { trim: false });
  const written = trimRows(book.find((s) => s.sheet === 'PeerCount')!.data);
  const headings = written.filter((row) => row[0] === 'Peers');
  expect(headings).toEqual(counts.map(() => ['Peers', ...names]));
  const ends = written.flatMap((row, i) => (row[0] === 'Peer count' ? [i] : []));
  expect(ends.map((i) => written[i]!.slice(1))).toEqual(counts);
  // each count is the number of lambdas above it
  for (const i of ends) {
    const lambdas = written.slice(i - names.length, i);
    expect(written[i]!.slice(1)).toEqual(names.map((_, c) => lambdas.filter((row) => row[c + 1] !== '-').length));
  }
});

const BELOW_1 = 'These peers score below 1, so they are not examples of best practice: ';

test.each([
  {
    what: 'scores below 1, because the DMU with it was scored without itself',
    rows: ['DMU,I1,O1', 'A,1,4', 'B,1,3', 'C,1,2'],
    options: { RETURN_TO_SCALE: 'CRS', USE_SUPER_EFFICIENCY: 'yes' },
    // without A, the best of the others is B
    want: [[`${BELOW_1}B`], ['Peers', 'A', 'B'], ['DMU'], ['A', '-', 1.333333333], ['B', 0.75, '-'], ['C', 0.5, '-'], ['Peer count', 2, 1]],
  },
  {
    what: 'scores below 1, because of zeros',
    rows: ['DMU,I1,I2,O1', 'A,0,10,1', 'B,0,5,1', 'M,1,1,3', 'T,1,100,2'],
    options: { INPUT_CATEGORIES: 'I1;I2', RETURN_TO_SCALE: 'VRS' },
    // I2 has no weight in T's score, so A is as good a peer as B
    want: [[`${BELOW_1}A`], ['Peers', 'A', 'B', 'M'], ['DMU'], ['A', '-', 1, '-'], ['B', '-', 1, '-'], ['M', '-', '-', 1], ['T', 0.5, '-', 0.5], ['Peer count', 1, 2, 2]],
  },
  {
    what: 'has no score, because no other DMU makes as much',
    rows: ['DMU,I1,O1', 'B,1,3', '007,1,4'],
    options: { RETURN_TO_SCALE: 'VRS', USE_SUPER_EFFICIENCY: 'yes' },
    want: [['These peers have no score: 007'], ['Peers', 'B', '007'], ['DMU'], ['B', '-', 1], ['007', 'Infeasible'], ['Peer count', 0, 1]],
  },
])('the peer count has a column and a note for a peer that $what', async ({ rows, options, want }) => {
  const input = tableToData(await readDataFile('data.csv', new TextEncoder().encode(rows.join('\n'))));
  const params = makeParameters({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', DEA_FORM: 'env', ORIENTATION: 'input', OUTPUT_FILE: 'out.xlsx', ...options });
  const outcome = runDea(highs, input.data, params);
  const sheets = solutionSheets({ outcome, input, params, runDate: RUN_DATE, seconds: 0 });
  checkSections(sheets, outcome);
  const sheet = sheets.find((s) => s.name === 'PeerCount')!;
  const written = [...sheetCells(sheet).values()].map((cells) => [...cells.values()].map((v) => (typeof v === 'number' ? Number(v.toFixed(9)) : v)));
  expect(written.slice(1)).toEqual(want);
});

// no reference case has a second phase with super efficiency's note above the
// Targets headings, or a DMU named like a heading
test('the heading rows are found below notes, and with DMUs named like them', async () => {
  const text = ['DMU,I1,O1', 'DMU,1,5', 'Peers,1,4', 'C,1,6', ''].join('\n');
  const input = tableToData(await readDataFile('data.csv', new TextEncoder().encode(text)));
  const params = makeParameters({
    INPUT_CATEGORIES: 'I1',
    OUTPUT_CATEGORIES: 'O1',
    DEA_FORM: 'env',
    RETURN_TO_SCALE: 'VRS',
    ORIENTATION: 'input',
    MAXIMIZE_SLACKS: 'yes',
    PEEL_THE_ONION: 'yes',
    USE_SUPER_EFFICIENCY: 'yes',
    OUTPUT_FILE: 'out.xlsx',
  });
  const outcome = runDea(highs, input.data, params);
  expect(outcome.models.map((m) => m.phase)).toContain(2);
  const sheets = solutionSheets({ outcome, input, params, runDate: RUN_DATE, seconds: 0 });
  checkSections(sheets, outcome);
  const targets = sheets.find((s) => s.name === 'Targets')!;
  for (const s of targets.sections!) expect(s.headingRow).toBe(s.firstRow + 2);
});

test('text longer than a cell of an xlsx file can hold is cut, as openpyxl does', async () => {
  const book = await readXlsxFile(await sheetsToXlsx([{ name: 'S', writes: [[0, 0, 'x'.repeat(32768)], [0, 1, 'y'.repeat(32767)]] }]));
  expect(book[0]!.data[0]!.map((cell) => String(cell).length)).toEqual([32767, 32767]);
});

test('sheet cells keep the last value written to each cell', () => {
  const sheet: OutputSheet = { name: 'S', writes: [[0, 0, 'a'], [0, 0, 'b'], [1, 2, 3]] };
  expect([...sheetCells(sheet)].map(([r, cells]) => [r, [...cells]])).toEqual([
    [0, [[0, 'b']]],
    [1, [[2, 3]]],
  ]);
});
