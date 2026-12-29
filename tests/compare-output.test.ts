/**
 * The comparison the end-to-end browser tests use (e2e/compare-output.ts):
 * pyDEA's own files match themselves, the differences pyDEA's hash order and
 * GUI explain are accepted, and any other change is reported.
 */
import { describe, expect, test } from 'vitest';
import { compareCsv, compareXlsx, guiParameter } from '../e2e/compare-output.ts';
import type { Sheet } from '../e2e/compare-output.ts';
import { pydeaCsvFiles, pydeaXlsx } from './io-reference.ts';
import type { XlsxCell } from './io-reference.ts';

const ENV = 'env_rts_lbnl';
const MULTI = 'multi_rts_lbnl';
const options = { otherSolution: false, outputFile: '', dmus: 92 };

const copy = (sheets: Sheet[]): Sheet[] => sheets.map((s) => ({ sheet: s.sheet, data: s.data.map((r) => [...r]) }));
const sheetOf = (sheets: Sheet[], name: string) => sheets.find((s) => s.sheet === name)!.data;
/** The first row whose first cells are the given values. */
const rowOf = (rows: XlsxCell[][], ...first: XlsxCell[]) => rows.find((r) => first.every((v, i) => r[i] === v))!;

describe('xlsx', () => {
  test("pyDEA's files match themselves", async () => {
    const want = (await pydeaXlsx(ENV)) as Sheet[];
    expect(compareXlsx(copy(want), want, options)).toEqual([]);
    const multi = (await pydeaXlsx(MULTI)) as Sheet[];
    expect(compareXlsx(copy(multi), multi, { ...options, otherSolution: true })).toEqual([]);
  });

  test('categories in another order are the same file', async () => {
    const want = (await pydeaXlsx(ENV)) as Sheet[];
    const got = copy(want);
    // swap the first two category columns of InputOutputWeights
    for (const row of sheetOf(got, 'InputOutputWeights')) if (row.length > 3) [row[2], row[3]] = [row[3]!, row[2]!];
    // swap the rows of the first two categories of every DMU on the Targets sheet, keeping column A
    const targets = sheetOf(got, 'Targets');
    targets.forEach((row, r) => {
      if (typeof row[0] === 'number' && r > 0 && targets[r - 1]![0] !== null && typeof targets[r - 1]![1] === 'string' && targets[r - 1]![1] !== 'Category') {
        const above = targets[r - 1]!;
        const [a, b] = [above.slice(1, 6), row.slice(1, 6)];
        above.splice(1, 5, ...b);
        row.splice(1, 5, ...a);
      }
    });
    expect(compareXlsx(got, want, options)).toEqual([]);
  });

  test('a score that differs by more than 1e-9 is reported, a smaller difference is not', async () => {
    const want = (await pydeaXlsx(ENV)) as Sheet[];
    const got = copy(want);
    const row = sheetOf(got, 'EfficiencyScores').find((r) => typeof r[1] === 'number' && (r[1] as number) < 1)!;
    const score = row[1] as number;
    row[1] = score + 5e-10;
    expect(compareXlsx(got, want, options)).toEqual([]);
    row[1] = score + 2e-9;
    expect(compareXlsx(got, want, options)).toHaveLength(1);
    // a multiplier score too
    const multi = (await pydeaXlsx(MULTI)) as Sheet[];
    const gotMulti = copy(multi);
    const multiRow = sheetOf(gotMulti, 'EfficiencyScores').find((r) => typeof r[1] === 'number' && (r[1] as number) < 1)!;
    multiRow[1] = (multiRow[1] as number) + 2e-9;
    expect(compareXlsx(gotMulti, multi, { ...options, otherSolution: true })).toHaveLength(1);
  });

  test('changed text, a missing row and a changed peer are reported', async () => {
    const want = (await pydeaXlsx(ENV)) as Sheet[];
    let got = copy(want);
    sheetOf(got, 'EfficiencyScores')[0]![0] = 'output orientation, CRS';
    expect(compareXlsx(got, want, options)).toHaveLength(1);
    got = copy(want);
    sheetOf(got, 'PeerCount').pop();
    expect(compareXlsx(got, want, options)).not.toEqual([]);
    got = copy(want);
    const peers = sheetOf(got, 'Peers');
    const peerRow = peers.find((r) => r[0] === null && typeof r[2] !== 'undefined' && r[2] !== null)!;
    peerRow[2] = 'nobody';
    expect(compareXlsx(got, want, options)).not.toEqual([]);
    got = copy(want);
    const lambdaRow = peers.find((r) => typeof r[3] === 'number' && (r[3] as number) < 1)!;
    sheetOf(got, 'Peers')[peers.indexOf(lambdaRow)]![3] = (lambdaRow[3] as number) + 1e-6;
    expect(compareXlsx(got, want, options)).toHaveLength(1);
  });

  test('multiplier weights need numbers where pyDEA has them, not the same numbers', async () => {
    const want = (await pydeaXlsx(MULTI)) as Sheet[];
    const got = copy(want);
    const weights = sheetOf(got, 'InputOutputWeights');
    const row = weights.find((r) => typeof r[2] === 'number')!;
    row[2] = (row[2] as number) + 0.1;
    const multiplier = { ...options, otherSolution: true };
    expect(compareXlsx(got, want, multiplier)).toEqual([]);
    row[2] = 'text';
    expect(compareXlsx(got, want, multiplier)).toHaveLength(1);
  });

  test("the Parameters sheet: run date and time are ignored, the GUI's rewrites are accepted, other changes reported", async () => {
    const want = (await pydeaXlsx(ENV)) as Sheet[];
    const got = copy(want);
    const params = sheetOf(got, 'Parameters');
    params[0]![1] = 'another date';
    params[1]![1] = 99;
    rowOf(params, 'INPUT_CATEGORIES')[1] = 'Energy;Price';
    rowOf(params, 'MODEL_TYPE')[1] = 'radial';
    expect(compareXlsx(got, want, options)).toEqual([]);
    rowOf(params, 'DATA_FILE')[1] = 'other.csv';
    expect(compareXlsx(got, want, options)).toHaveLength(1);
  });
});

describe('csv', () => {
  test("pyDEA's files match themselves", () => {
    expect(compareCsv(pydeaCsvFiles(ENV), pydeaCsvFiles(ENV), options)).toEqual([]);
    expect(compareCsv(pydeaCsvFiles(MULTI), pydeaCsvFiles(MULTI), { ...options, otherSolution: true })).toEqual([]);
  });

  test('a file without the UTF-8 marker is reported, from either program', () => {
    const want = pydeaCsvFiles(ENV);
    const without = new Map(want).set('EfficiencyScores', want.get('EfficiencyScores')!.slice(1));
    expect(compareCsv(without, want, options)).toEqual(['EfficiencyScores.csv: no UTF-8 marker']);
    expect(compareCsv(want, without, options)).toEqual(["EfficiencyScores.csv: pyDEA's file has no UTF-8 marker"]);
  });

  // the Parameters sheet's first three lines are not compared, so only the marker check can see it there
  test.each(['EfficiencyScores', 'Parameters'])('a second UTF-8 marker in %s.csv is reported, from either program', (name) => {
    const want = pydeaCsvFiles(ENV);
    const doubled = new Map(want).set(name, `\uFEFF${want.get(name)!}`);
    expect(compareCsv(doubled, want, options)).toEqual([`${name}.csv: a second UTF-8 marker`]);
    expect(compareCsv(want, doubled, options)).toEqual([`${name}.csv: pyDEA's file has a second UTF-8 marker`]);
  });

  test("pyDEA's Windows line ends are accepted, a changed line still reported", () => {
    const want = new Map([...pydeaCsvFiles(ENV)].map(([name, text]) => [name, text.replace(/\r?\n/g, '\r\n')]));
    expect(compareCsv(pydeaCsvFiles(ENV), want, options)).toEqual([]);
    const got = new Map(pydeaCsvFiles(ENV));
    got.set('EfficiencyScores', got.get('EfficiencyScores')!.replace('59,0.897367', '59,0.8'));
    expect(compareCsv(got, want, options)).toHaveLength(1);
  });

  test('one unit in the sixth decimal is accepted, more is reported', () => {
    const want = pydeaCsvFiles(ENV);
    const change = (from: string, to: string) => {
      const got = new Map(want);
      const text = got.get('EfficiencyScores')!;
      expect(text).toContain(from);
      got.set('EfficiencyScores', text.replace(from, to));
      return compareCsv(got, want, options);
    };
    expect(change('59,0.897367', '59,0.897368')).toEqual([]);
    expect(change('59,0.897367', '59,0.897369')).toHaveLength(1);
    expect(change('59,0.897367', '59,x')).toHaveLength(1);
  });

  test('categories in another order are the same file', () => {
    const want = pydeaCsvFiles(ENV);
    const got = new Map(want);
    const swap = (line: string) => {
      const c = line.split(',');
      if (c.length > 3) [c[2], c[3]] = [c[3]!, c[2]!];
      return c.join(',');
    };
    got.set('InputOutputWeights', want.get('InputOutputWeights')!.split('\n').map(swap).join('\n'));
    expect(compareCsv(got, want, options)).toEqual([]);
  });
});

test("parameters as pyDEA's GUI holds them", () => {
  expect(guiParameter('INPUT_CATEGORIES', 'I1; I2;I3')).toBe(guiParameter('INPUT_CATEGORIES', 'I3;I1;I2'));
  expect(guiParameter('RETURN_TO_SCALE', 'both')).toBe(guiParameter('RETURN_TO_SCALE', 'VRS;CRS'));
  expect(guiParameter('MODEL_TYPE', '')).toBe('radial');
  expect(guiParameter('MODEL_TYPE', 'SBM')).toBe('SBM');
  expect(guiParameter('MULTIPLIER_MODEL_TOLERANCE', '')).toBe('0');
  expect(guiParameter('MULTIPLIER_MODEL_TOLERANCE', '-1')).toBe('0');
  expect(guiParameter('MULTIPLIER_MODEL_TOLERANCE', '0.000000')).toBe(guiParameter('MULTIPLIER_MODEL_TOLERANCE', '0'));
  expect(guiParameter('MULTIPLIER_MODEL_TOLERANCE', '1e-6')).toBe('0.000001');
  expect(guiParameter('DEA_FORM', '')).toBe('env');
  expect(guiParameter('DATA_FILE', 'a.csv')).toBe('a.csv');
});
