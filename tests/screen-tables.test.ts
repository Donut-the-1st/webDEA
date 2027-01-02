/**
 * The tables of the Solution tab (src/ui/screen-tables.ts), made from the
 * sheets of a run: for every solved reference case they must show the values
 * of the saved sheets, and nothing else.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { lpStatusText, makeParameters, runDea } from '../src/core/index.ts';
import type { Parameters, RunOutcome } from '../src/core/index.ts';
import { formatCell, readDataFile, sheetCells, solutionSheets, tableToData } from '../src/io/index.ts';
import type { InputData, OutputSheet, SheetSection } from '../src/io/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import { efficiencyTable, modelTable, parametersTable, screenTabs, screenText, STATUS_MEANINGS } from '../src/ui/screen-tables.ts';
import type { ScreenTable } from '../src/ui/screen-tables.ts';
import { caseInput } from './io-reference.ts';
import { isErrorCase, loadReference, referenceCases } from './reference.ts';

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
});

interface Result {
  outcome: RunOutcome;
  sheets: OutputSheet[];
}

function solve(input: InputData, params: Parameters): Result {
  const outcome = runDea(highs, input.data, params);
  return { outcome, sheets: solutionSheets({ outcome, input, params, runDate: new Date(2027, 0, 2), seconds: 1 }) };
}

async function solveCsv(lines: string[], changes: Partial<Parameters>): Promise<Result> {
  const input = tableToData(await readDataFile('data.csv', new TextEncoder().encode(`${lines.join('\n')}\n`)));
  return solve(input, makeParameters({ DEA_FORM: 'env', ORIENTATION: 'input', ...changes }));
}

async function hospitals(changes: Partial<Parameters>): Promise<Result> {
  return solve(await caseInput('env_rts_page181'), makeParameters({ ...loadReference('env_rts_page181').parameters, ...changes }));
}

const sheetOf = (sheets: OutputSheet[], name: string) => sheets.find((s) => s.name === name)!;
const texts = (table: ScreenTable) => table.rows.map((row) => row.map((cell) => (cell ? screenText(cell) : '')));
const values = (table: ScreenTable) => table.rows.map((row) => row.flatMap((cell) => (cell ? [cell.value] : [])));
const headingTexts = (table: ScreenTable) => table.headings.map((row) => row.map((h) => h.text));
const width = (table: ScreenTable, row: number) => table.headings[row]!.reduce((sum, h) => sum + h.span, 0);

/** The rows of a section below its headings, from the sheet itself: [column, value] of each cell. */
function sectionRows(sheet: OutputSheet, section: SheetSection) {
  const cells = sheetCells(sheet);
  const first = section.headingRow + (sheet.name === 'PeerCount' ? 2 : 1);
  const rows: [number, string | number][][] = [];
  for (let r = first; r <= section.lastRow; r++) {
    const row = cells.get(r);
    if (row) rows.push([...row].sort(([a], [b]) => a - b));
  }
  return rows;
}

test('scores of Hospitals, CRS and VRS, are side by side', async () => {
  const { sheets } = await hospitals({ RETURN_TO_SCALE: 'CRS;VRS', ORIENTATION: 'input' });
  const table = efficiencyTable(sheets);
  expect(table.headings).toEqual([
    [
      { text: '', span: 1, numeric: false },
      { text: 'Input orientation', span: 2, numeric: false },
      { text: '', span: 1, numeric: false },
    ],
    [
      { text: 'DMU', span: 1, numeric: false },
      { text: 'CRS', span: 1, numeric: true },
      { text: 'VRS', span: 1, numeric: true },
      { text: 'Returns to scale', span: 1, numeric: false },
    ],
  ]);
  const rows = texts(table);
  expect(rows).toHaveLength(14);
  expect(rows.find(([name]) => name === 'H1')).toEqual(['H1', '0.954560', '1.000000', 'IRS']);
  expect(rows.find(([name]) => name === 'H4')).toEqual(['H4', '0.701828', '0.851160', 'IRS']);
  expect(table.notes).toEqual([]);
  expect(table.statuses).toEqual([]);
});

describe.each(referenceCases().filter((c) => !isErrorCase(c)))('each number on screen is the one in the saved sheet: %s', (name) => {
  let result: Result;
  beforeAll(async () => {
    result = solve(await caseInput(name), loadReference(name).parameters);
  }, 120_000);

  test('Efficiency', () => {
    const { outcome, sheets } = result;
    const table = efficiencyTable(sheets);
    const sheet = sheetOf(sheets, 'EfficiencyScores');
    const cells = sheetCells(sheet);
    const sections = sheet.sections!;
    const dmus = outcome.data.dmus.length;
    expect(table.rows).toHaveLength(dmus);
    expect([width(table, 0), width(table, 1)]).toEqual([table.rows[0]!.length, table.rows[0]!.length]);

    // the models' columns, found by their two headings
    const above = table.headings[0]!.flatMap((h) => Array.from({ length: h.span }, () => h.text));
    const names = { input: 'Input orientation', output: 'Output orientation', non: 'Non-oriented' };
    const seen = new Set<number>([0]);
    for (const s of sections) {
      const label = s.phase === 2 ? `${s.returnsToScale} second phase` : s.returnsToScale;
      const column = table.headings[1]!.findIndex((h, c) => h.text === label && above[c] === names[s.orientation]);
      expect(column, s.model).toBeGreaterThan(0);
      seen.add(column);
      table.rows.forEach((row, d) => {
        expect(row[0]!.value).toBe(cells.get(s.headingRow + 1 + d)!.get(0));
        expect(row[column]!.value, `${s.model}, row ${d}`).toBe(cells.get(s.headingRow + 1 + d)!.get(1));
      });
    }
    expect(seen.size).toBe(sections.length + 1);

    // the labels of the run itself
    const labelColumns = table.headings[1]!.flatMap((h, c) => (h.text === 'Returns to scale' ? [c] : []));
    const labelled = (['input', 'output'] as const).filter((o) => outcome.models.some((m) => m.orientation === o && m.dmus.some((d) => d.rtsClassification)));
    expect(labelColumns).toHaveLength(labelled.length);
    labelled.forEach((orientation, i) => {
      // a DMU has its label on the Peers sheet if one of its models has a solution
      const models = outcome.models.filter((m) => m.orientation === orientation && m.dmus.some((d) => d.rtsClassification));
      table.rows.forEach((row, d) => {
        const solved = models.filter((m) => m.dmus[d]!.status === 'optimal');
        expect(row[labelColumns[i]!]?.value).toBe(solved.length ? (solved[0]!.dmus[d]!.rtsClassification ?? 'n/a') : undefined);
      });
      labelColumns.forEach((c) => seen.add(c));
    });

    // the categorical value and the missing values, once
    const rest = table.headings[1]!.flatMap((_, c) => (seen.has(c) ? [] : [c]));
    const first = sections[0]!;
    expect(rest.map((c) => table.headings[1]![c]!.text)).toEqual([...cells.get(first.headingRow)!].filter(([c]) => c > 1).map(([, v]) => v));
    rest.forEach((c, i) => {
      table.rows.forEach((row, d) => expect(row[c]?.value).toBe(cells.get(first.headingRow + 1 + d)!.get(2 + i)));
    });
    expect([...table.statuses].sort()).toEqual([...new Set(outcome.models.flatMap((m) => m.dmus.filter((d) => d.status !== 'optimal').map((d) => lpStatusText(d.status))))].sort());
  });

  test('the sheets with one model at a time', () => {
    const { outcome, sheets } = result;
    for (const tab of screenTabs(sheets)) {
      const sheet = sheetOf(sheets, tab.sheet);
      for (const section of tab.models) {
        const where = `${tab.sheet}, ${section.model}`;
        const table = modelTable(sheet, section);
        const cells = sheetCells(sheet);
        const rows = sectionRows(sheet, section);
        expect(values(table), where).toEqual(rows.map((row) => row.map(([, v]) => v)));
        expect(table.headings, where).toHaveLength(1);
        // each value is under its own heading, or under an empty one
        const headings = cells.get(section.headingRow)!;
        table.rows.forEach((row, r) => {
          expect(row, where).toHaveLength(table.headings[0]!.length);
          const shown = row.flatMap((cell, c) => (cell ? [table.headings[0]![c]!.text] : []));
          const own = rows[r]!.map(([c]) => (c === 0 ? 'DMU' : String(headings.get(c) ?? '')));
          expect(shown, where).toEqual(own);
        });
        const above: unknown[] = [];
        for (let r = section.firstRow + 1; r < section.headingRow; r++) above.push(cells.get(r)!.get(0));
        expect(table.notes, where).toEqual(above);
        const model = outcome.models.find((m) => m.model === section.model)!;
        const statuses = new Set(model.dmus.filter((d) => d.status !== 'optimal').map((d) => lpStatusText(d.status)));
        expect([...table.statuses].sort(), where).toEqual([...statuses].sort());
        for (const status of statuses) expect(STATUS_MEANINGS[status]).toBeTruthy();
      }
    }
  });

  test('a number that six decimals show is shown as in the csv files', () => {
    const { sheets } = result;
    const tables = [efficiencyTable(sheets), ...sheets.flatMap((s) => (s.name === 'EfficiencyScores' ? [] : (s.sections ?? []).map((section) => modelTable(s, section))))];
    const different: string[] = [];
    for (const table of tables) {
      for (const cell of table.rows.flat()) {
        const text = cell && formatCell(cell.value, cell.kind);
        if (cell && text !== '0.000000' && text !== '-0.000000' && screenText(cell) !== text) different.push(`${text}: ${screenText(cell)}`);
      }
    }
    expect(different).toEqual([]);
  });

  test('Parameters', () => {
    const sheet = sheetOf(result.sheets, 'Parameters');
    const table = parametersTable(sheet);
    const rows = [...sheetCells(sheet)].sort(([a], [b]) => a - b).map(([, row]) => [...row.values()]);
    expect(table.notes).toEqual(rows.slice(0, 2).map((row) => row.join(' ')));
    expect(headingTexts(table)).toEqual([rows[2]]);
    expect(values(table)).toEqual(rows.slice(3));
  });
});

test('the tabs have plain names, and the models each can show', async () => {
  const { sheets } = await hospitals({ RETURN_TO_SCALE: 'VRS', ORIENTATION: 'input', MAXIMIZE_SLACKS: 'yes', PEEL_THE_ONION: 'yes' });
  const both = ['input orientation, VRS', 'input orientation, VRS second phase'];
  expect(screenTabs(sheets).map((t) => [t.sheet, t.label, t.models.map((m) => m.model)])).toEqual([
    ['EfficiencyScores', 'Efficiency', []],
    ['Peers', 'Peers', both],
    ['PeerCount', 'Peer count', both],
    ['InputOutputWeights', 'Weights', both],
    ['WeightedData', 'Weighted data', both],
    ['Targets', 'Targets', both],
    ['OnionRank', 'Onion rank', both.slice(0, 1)],
    ['Parameters', 'Parameters', []],
  ]);
});

test('a peer that scores below 1 has a column of its own and is named in a note', async () => {
  const { sheets } = await solveCsv(
    ['DMU,I1,O1', 'A,1,4', 'B,1,3', 'C,1,2'],
    { INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', RETURN_TO_SCALE: 'CRS', USE_SUPER_EFFICIENCY: 'yes' },
  );
  const sheet = sheetOf(sheets, 'PeerCount');
  const table = modelTable(sheet, sheet.sections![0]!);
  expect(table.notes).toEqual(['These peers score below 1, so they are not examples of best practice: B']);
  expect(headingTexts(table)).toEqual([['DMU', 'A', 'B']]);
  expect(texts(table)).toEqual([
    ['A', '-', '1.333333'],
    ['B', '0.750000', '-'],
    ['C', '0.500000', '-'],
    ['Peer count', '2.000000', '1.000000'],
  ]);
  expect(table.statuses).toEqual([]);
});

test("names that look like labels don't move rows", async () => {
  const names = ['DMU', 'Peer count', 'input orientation, VRS'];
  const { sheets, outcome } = await solveCsv(
    ['DMU,I1,O1', 'DMU,2,1', 'Peer count,1,4', '"input orientation, VRS",3,6'],
    { INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', RETURN_TO_SCALE: 'CRS;VRS' },
  );
  const scores = efficiencyTable(sheets);
  expect(scores.rows.map((row) => row[0]!.value)).toEqual(names);
  outcome.models.forEach((m, i) => expect(scores.rows.map((row) => row[i + 1]!.value)).toEqual(m.dmus.map((d) => d.efficiency)));
  expect(scores.rows.map((row) => row[3]!.value)).toEqual(outcome.models[0]!.dmus.map((d) => d.rtsClassification));
  const peerCount = sheetOf(sheets, 'PeerCount');
  for (const section of peerCount.sections!) {
    expect(modelTable(peerCount, section).rows.map((row) => row[0]!.value)).toEqual([...names, 'Peer count']);
  }
  const peers = sheetOf(sheets, 'Peers');
  for (const section of peers.sections!) {
    expect(modelTable(peers, section).rows.flatMap((row) => (row[0] ? [row[0].value] : []))).toEqual(names);
  }
});

test('16 models: both orientations, four returns to scale, two phase', async () => {
  const { sheets, outcome } = await hospitals({ RETURN_TO_SCALE: 'CRS;VRS;NIRS;NDRS', ORIENTATION: 'both', MAXIMIZE_SLACKS: 'yes' });
  expect(outcome.models).toHaveLength(16);
  const table = efficiencyTable(sheets);
  // with two orientations, each returns to scale column says which one it is for
  expect(table.headings[0]!.map((h) => [h.text, h.span])).toEqual([
    ['', 1],
    ['Input orientation', 8],
    ['Output orientation', 8],
    ['Input orientation', 1],
    ['Output orientation', 1],
  ]);
  const models = ['CRS', 'VRS', 'NIRS', 'NDRS'].flatMap((rts) => [rts, `${rts} second phase`]);
  expect(headingTexts(table)[1]).toEqual(['DMU', ...models, ...models, 'Returns to scale', 'Returns to scale']);
  const inOrder = (['input', 'output'] as const).flatMap((o) => outcome.models.filter((m) => m.orientation === o));
  inOrder.forEach((m, i) => expect(table.rows.map((row) => row[i + 1]!.value), m.model).toEqual(m.dmus.map((d) => d.efficiency)));
});

test('a status is told apart from a category with the same name', async () => {
  const { sheets, outcome } = await solveCsv(
    ['DMU,Infeasible,O1', 'A,2,1', 'B,1,4', 'C,3,6'],
    { INPUT_CATEGORIES: 'Infeasible', OUTPUT_CATEGORIES: 'O1', RETURN_TO_SCALE: 'CRS' },
  );
  expect(outcome.models[0]!.dmus.every((d) => d.status === 'optimal')).toBe(true);
  const targets = sheetOf(sheets, 'Targets');
  expect(modelTable(targets, targets.sections![0]!).statuses).toEqual([]);
});

test('small numbers', () => {
  const shown = (value: number) => screenText({ value });
  expect(shown(3.2e-7)).toBe('3.2e-7');
  expect(shown(-3.2e-7)).toBe('-3.2e-7');
  expect(shown(1e-15)).toBe('1.0e-15');
  expect(shown(4e-17)).toBe('0.000000');
  expect(shown(-4e-17)).toBe('0.000000');
  expect(shown(0)).toBe('0.000000');
  expect(shown(-0)).toBe('0.000000');
  expect(shown(6e-7)).toBe('0.000001');
  expect(shown(0.25)).toBe('0.250000');
  // a name or a text is never a small number
  expect(screenText({ value: 1e-7, kind: 'name' })).toBe('1e-7');
  expect(screenText({ value: '0.000000' })).toBe('0.000000');
});

test('rounding noise on Targets is shown as 0, and keeps its value', async () => {
  const { sheets } = await hospitals({ RETURN_TO_SCALE: 'CRS;VRS;NIRS;NDRS', ORIENTATION: 'both', MAXIMIZE_SLACKS: 'yes', USE_SUPER_EFFICIENCY: 'yes' });
  const sheet = sheetOf(sheets, 'Targets');
  const table = modelTable(sheet, sheet.sections![0]!);
  const nonRadial = table.headings[0]!.findIndex((h) => h.text === 'Non-radial');
  // the values of Hospitals are in the thousands, and the solver leaves differences such as 6.4e-10
  const small = table.rows.flatMap((row) => {
    const cell = row[nonRadial];
    return typeof cell?.value === 'number' && cell.value !== 0 && Math.abs(cell.value) < 5e-7 ? [cell] : [];
  });
  expect(small.length).toBeGreaterThan(0);
  expect(small.map(screenText)).toEqual(small.map(() => '0.000000'));
  const saved = sectionRows(sheet, sheet.sections![0]!).flat().map(([, value]) => value);
  for (const cell of small) expect(saved).toContain(cell.value);
});

/** A sheet with one row of values below its headings. */
function oneRow(name: string, headings: string[], row: (string | number)[]) {
  const section: SheetSection = { model: 'M', orientation: 'input', returnsToScale: 'CRS', phase: 1, firstRow: 0, headingRow: 1, lastRow: 2 };
  const sheet: OutputSheet = {
    name,
    writes: [[0, 0, 'M'], ...headings.map((h, c) => [1, c, h] as const), ...row.map((v, c) => [2, c, v] as const)],
    sections: [section],
  };
  return texts(modelTable(sheet, section))[0];
}

test('a small number is noise only beside much larger values of the same category', () => {
  const targets = ['DMU', 'Category', 'Original', 'Target', 'Radial', 'Non-radial'];
  expect(oneRow('Targets', targets, ['A', 'I1', 0.5, 0.5, 0, 3.2e-7])).toEqual(['A', 'I1', '0.500000', '0.500000', '0.000000', '3.2e-7']);
  expect(oneRow('Targets', targets, ['A', 'I1', 500, 500, 0, -3.2e-7])!.at(-1)).toBe('0.000000');
  // but never a number that six decimals show, as in Book1
  expect(oneRow('Targets', targets, ['A', 'Out', 31397927, 31397927, 0, 0.0000012740492820739746])!.at(-1)).toBe('0.000001');
  // the score and the categorical value are not in the category's units
  expect(oneRow('Targets', [...targets, 'Categorical: X'], [1, 'I1', 3e-10, 3e-10, 0, 0, 4])!.slice(2, 4)).toEqual(['3.0e-10', '3.0e-10']);
  // a tiny weight beside a large one is real
  expect(oneRow('InputOutputWeights', ['DMU', 'Efficiency', 'I1', 'O1'], ['A', 1, 5000, 3.2e-7])).toEqual(['A', '1.000000', '5000.000000', '3.2e-7']);
});

test('an original value or a target is never noise, however small', () => {
  const targets = ['DMU', 'Category', 'Original', 'Target', 'Radial', 'Non-radial'];
  expect(oneRow('Targets', targets, ['A', 'O1', 3.2e-7, 500, 0, 500])).toEqual(['A', 'O1', '3.2e-7', '500.000000', '0.000000', '500.000000']);
  expect(oneRow('Targets', targets, ['A', 'I1', 500, 3.2e-7, -500, 3.2e-7])).toEqual(['A', 'I1', '500.000000', '3.2e-7', '-500.000000', '0.000000']);
});

test('the meanings of the status words', () => {
  expect(STATUS_MEANINGS['Infeasible']).toBe('No score exists for this DMU with these settings.');
  expect(STATUS_MEANINGS['Unbounded']).toBe('The model has no finite best solution with these settings, so there is no score to show.');
  for (const status of ['notSolved', 'error', 'unknown', 'infeasibleOrUnbounded', 'negativeScore'] as const) {
    expect(STATUS_MEANINGS[lpStatusText(status)]).toBe('The solver could not find a score for this DMU.');
  }
});
