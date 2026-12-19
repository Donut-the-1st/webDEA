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
 *   compared value by value; the others are compared by their labels.
 */
import fs from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import readXlsxFile from 'read-excel-file/universal-single-thread';
import { beforeAll, describe, expect, test } from 'vitest';
import { runDea } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import { readDataFile, sheetCells, sheetsToCsvZip, sheetsToXlsx, sheetToCsv, solutionSheets, tableToData } from '../src/io/index.ts';
import type { InputData, OutputSheet } from '../src/io/index.ts';
import { categoryOrder, loadReference, referenceCases } from './reference.ts';
import { caseDataPath, pydeaCsvFiles, pydeaXlsx, writtenParameters } from './io-reference.ts';
import type { XlsxCell } from './io-reference.ts';

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
});

const solvedCases = referenceCases().filter((c) => !c.startsWith('error_'));
const RUN_DATE = new Date(2026, 11, 19, 6, 0, 16);
const EPSILON = Number.EPSILON;
const SCORE_TOLERANCE = 1e-9;

interface CaseOutput {
  input: InputData;
  xlsx: OutputSheet[];
  csv: OutputSheet[];
}

async function caseOutput(name: string): Promise<CaseOutput> {
  const reference = loadReference(name);
  const file = caseDataPath(name);
  const input = tableToData(await readDataFile(file, fs.readFileSync(file)));
  const outcome = runDea(highs, input.data, reference.parameters, { categoryOrder: categoryOrder(reference) });
  const sheets = (format: 'xlsx' | 'csv') =>
    solutionSheets({ outcome, input, params: writtenParameters(reference, format), runDate: RUN_DATE, seconds: 0.044896 });
  return { input, xlsx: sheets('xlsx'), csv: sheets('csv') };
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

describe.each(solvedCases)('%s', (name) => {
  const reference = loadReference(name);
  const multiplier = reference.parameters.DEA_FORM === 'multi' && reference.parameters.MODEL_TYPE.trim() !== 'SBM';
  let output: CaseOutput;
  beforeAll(async () => {
    output = await caseOutput(name);
  }, 120_000);

  test('the xlsx file has pyDEA\'s sheets and cells', async () => {
    const got = await readXlsxFile(await sheetsToXlsx(output.xlsx), { trim: false });
    const want = await pydeaXlsx(name);
    expect(got.map((s) => s.sheet)).toEqual(want.map((s) => s.sheet));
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
      if (multiplier && !['EfficiencyScores', 'OnionRank'].includes(sheet.sheet)) {
        // weights and lambdas can be another optimal solution: compare the labels
        const labels = (rows: XlsxCell[][]) => rows.filter((r) => typeof r[0] === 'string' && /orientation|^DMU$|^Efficient Peers$/.test(r[0] as string)).map((r) => r[0]);
        expect(labels(gotRows), label).toEqual(labels(wantRows));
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
      const gotText = strFromU8(zip[`result/${sheet.name}.csv`]!);
      expect(gotText).toBe(sheetToCsv(sheet));
      const got = gotText.split('\n');
      const exp = want.get(sheet.name)!.split('\n');
      const label = `${sheet.name}.csv`;
      if (sheet.name === 'Parameters') {
        expect(got[0], label).toBe('');
        expect(got[1], label).toBe('Run date and time:,Sat Dec 19 06:00:16 2026');
        expect(got[2], label).toBe('Calculation time:,0.044896 seconds');
        expect(got.slice(3), label).toEqual(exp.slice(3));
        continue;
      }
      if (multiplier && sheet.name !== 'EfficiencyScores' && sheet.name !== 'OnionRank') {
        const labels = (lines: string[]) => lines.filter((l) => /orientation|^DMU,|^Efficient Peers/.test(l)).map((l) => l.split(',')[0]);
        expect(labels(got), label).toEqual(labels(exp));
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

test('sheet cells keep the last value written to each cell', () => {
  const sheet: OutputSheet = { name: 'S', writes: [[0, 0, 'a'], [0, 0, 'b'], [1, 2, 3]] };
  expect([...sheetCells(sheet)].map(([r, cells]) => [r, [...cells]])).toEqual([
    [0, [[0, 'b']]],
    [1, [[2, 3]]],
  ]);
});
