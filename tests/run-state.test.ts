/** Whether the results on screen still match the data and the settings (src/ui/run-state.ts). */
import { describe, expect, test } from 'vitest';
import { makeParameters, PARAMETER_NAMES } from '../src/core/params.ts';
import type { Parameters } from '../src/core/params.ts';
import { claimNames, removeColumns, setCell, setName } from '../src/ui/grid.ts';
import type { Grid } from '../src/ui/grid.ts';
import { changeSince, dataKey, settingsKey } from '../src/ui/run-state.ts';
import { defaultParameters, normalizeLoaded, setFlag, setReturnsToScale, setRole, storeTypedLines } from '../src/ui/settings.ts';
import type { ColumnUse } from '../src/ui/settings.ts';
import { LARGE_HEADER, largeData } from './large-data.ts';

const USED = ['I1', 'O1'];

function table(rows: [string, ...string[]][], categories = ['I1', 'O1', 'X']): Grid {
  const grid: Grid = { dmuHeader: '', categories: [...categories], rows: rows.map(([name, ...values]) => ({ name, values })) };
  claimNames(grid, ['input', 'output', null]);
  return grid;
}
const small = () => table([['A', '1', '3', '5'], ['B', '4', '1', '6']]);
const params = (values: Partial<Parameters> = {}): Parameters => ({ ...defaultParameters(), INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', ...values });
const keys = (grid: Grid, p: Parameters) => ({ data: dataKey(grid, USED), settings: settingsKey(p) });

describe('changeSince', () => {
  const run = keys(small(), params());

  test('nothing changed', () => {
    expect(changeSince(run, keys(small(), params()))).toBeNull();
  });

  test('a value in a used column, until it is undone', () => {
    const grid = small();
    setCell(grid, 0, 0, '2');
    expect(changeSince(run, keys(grid, params()))).toBe('data');
    setCell(grid, 0, 0, '1');
    expect(changeSince(run, keys(grid, params()))).toBeNull();
  });

  test('a value in a column that is not used does not count, also one that cannot be read', () => {
    const grid = small();
    for (const text of ['7', 'x', '']) {
      setCell(grid, 0, 2, text);
      claimNames(grid, ['input', 'output', null], [2]);
      expect(changeSince(run, keys(grid, params()))).toBeNull();
    }
  });

  test('the name of a DMU', () => {
    const grid = small();
    setName(grid, 0, 'C');
    expect(changeSince(run, keys(grid, params()))).toBe('data');
    setName(grid, 0, 'A');
    expect(changeSince(run, keys(grid, params()))).toBeNull();
  });

  test('another column, until it is undone in any order', () => {
    const more = setRole(params(), 'X', 'input');
    expect(changeSince(run, keys(small(), more))).toBe('settings');
    expect(changeSince(run, keys(small(), setRole(more, 'X', null)))).toBeNull();
    const again = setRole(setRole(more, 'I1', null), 'I1', 'input');
    expect(again.INPUT_CATEGORIES).not.toBe(more.INPUT_CATEGORIES);
    expect(settingsKey(again)).toBe(settingsKey(more));
  });

  test('both', () => {
    const grid = small();
    setCell(grid, 1, 1, '9');
    expect(changeSince(run, keys(grid, setReturnsToScale(params(), 'CRS', true)))).toBe('both');
  });
});

describe('dataKey', () => {
  const key = (grid: Grid) => dataKey(grid, USED);

  test('numbers are compared by value', () => {
    expect(key(table([['A', '1.0', '3e0'], ['B', ' 4 ', '1']]))).toBe(key(small()));
  });

  test('a column keeps its key when it is not chosen any more', () => {
    const grid = small();
    claimNames(grid, [null, 'output', null]);
    expect(key(grid)).toBe(key(small()));
  });

  test('a column that is gone, has another heading, or has a value that cannot be read is a change', () => {
    const gone = small();
    removeColumns(gone, new Set([0]));
    const renamed = small();
    renamed.categories[0] = '';
    claimNames(renamed, ['input', 'output', null]);
    const others = ['abc', '-1', 'nan', 'inf', ''].map((text) => {
      const grid = small();
      setCell(grid, 0, 0, text);
      claimNames(grid, ['input', 'output', null], [0]);
      return key(grid);
    });
    const all = [key(small()), key(gone), key(renamed), ...others];
    // two columns that are gone are the same
    expect(new Set(all).size).toBe(all.length - 1);
  });

  test('different data never has the same key, whatever its characters', () => {
    const names: [string, string][] = [
      ['A', 'B'],
      ['A,B', 'B'],
      ['A","B', 'B'],
      ['A\n', 'B'],
      ['A\u0000B', ''],
      ['A', 'B,1'],
      ['\ud800', 'B'],
      ['\udc00', 'B'],
      ['\\ud800', 'B'],
    ];
    // a name with a line end counts as the run is given it, without it
    const grids = names.map(([a, b]) => key(table([[a, '1', '2'], [b, '1', '2']])));
    expect(new Set(grids).size).toBe(names.length - 1);
    // the same texts in other places
    expect(key(table([['A', '1', '23'], ['B', '4', '1']]))).not.toBe(key(table([['A', '12', '3'], ['B', '4', '1']])));
    expect(key(table([['B', '4', '1'], ['A', '1', '3']]))).not.toBe(key(small()));
    // a bad text that looks like the key of a number or of an empty cell
    expect(key(table([['A', 'null', '3'], ['B', '4', '1']]))).not.toBe(key(table([['A', '', '3'], ['B', '4', '1']])));
    // a name from a number cell is another name than the same text, until it is typed differently
    const number = small();
    number.rows[0] = { name: '2019', original: 2019, values: ['1', '3'] };
    expect(key(number)).not.toBe(key(table([['2019', '1', '3'], ['B', '4', '1']])));
    const before = key(number);
    setName(number, 0, '20190');
    expect(key(number)).not.toBe(before);
    setName(number, 0, '2019');
    expect(key(number)).toBe(before);
  });

  test('of two columns with one heading, the one that has the name counts', () => {
    const grid = table([['A', '1', '3', '7'], ['B', '4', '1', '8']], ['I1', 'O1', 'I1']);
    expect(key(grid)).toBe(key(small()));
    setCell(grid, 0, 2, '9');
    expect(key(grid)).toBe(key(small()));
  });

  test('another column with the same heading does not stand in for a chosen one that lost its heading', () => {
    const columns = ['I1', 'O1', 'I1'];
    const grid = table([['A', '1', '3', '1'], ['B', '4', '1', '4']], columns);
    const before = key(grid);
    grid.categories[0] = '';
    claimNames(grid, ['input', 'output', null], [0]);
    expect(key(grid)).not.toBe(before);
    grid.categories[0] = 'I1';
    claimNames(grid, ['input', 'output', null], [0]);
    expect(key(grid)).toBe(before);
  });

  test.each([
    [1000, 50],
    [5000, 250],
  ])('%i DMUs take under %i ms', (count, limit) => {
    const grid: Grid = { dmuHeader: '', categories: LARGE_HEADER.slice(1), rows: largeData(count).map(([name, ...values]) => ({ name, values: values.map(String) })) };
    const roles: ColumnUse[] = ['input', 'input', 'input', 'output', 'output'];
    claimNames(grid, roles);
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      dataKey(grid, grid.categories);
      return performance.now() - start;
    });
    // the median, as another test file can take the processor for a moment
    expect(times.sort((a, b) => a - b)[2]).toBeLessThan(limit);
  });
});

describe('settingsKey', () => {
  test('every parameter counts, but not the names of the files', () => {
    const values: Partial<Record<(typeof PARAMETER_NAMES)[number], string>> = {
      INPUT_CATEGORIES: 'I2',
      OUTPUT_CATEGORIES: 'O2',
      DEA_FORM: 'multi',
      RETURN_TO_SCALE: 'CRS',
      ORIENTATION: 'both',
      NON_DISCRETIONARY_CATEGORIES: 'I1',
      WEAKLY_DISPOSAL_CATEGORIES: 'I1',
      USE_SUPER_EFFICIENCY: 'yes',
      ABS_WEIGHT_RESTRICTIONS: 'I1 <= 1',
      VIRTUAL_WEIGHT_RESTRICTIONS: 'I1 <= 1',
      PRICE_RATIO_RESTRICTIONS: 'I1/O1 <= 1',
      MAXIMIZE_SLACKS: 'yes',
      MULTIPLIER_MODEL_TOLERANCE: '0.01',
      CATEGORICAL_CATEGORY: 'X',
      PEEL_THE_ONION: 'yes',
      MODEL_TYPE: 'SBM',
      MISSING_VALUES: 'dummy values',
    };
    expect(Object.keys(values)).toHaveLength(PARAMETER_NAMES.length - 2);
    const all = [settingsKey(params()), ...Object.entries(values).map(([name, value]) => settingsKey(params({ [name]: value })))];
    expect(new Set(all).size).toBe(all.length);
    expect(settingsKey(params({ DATA_FILE: 'a.csv', OUTPUT_FILE: 'b.xlsx' }))).toBe(settingsKey(params()));
  });

  test('the same settings written differently in a parameters file', () => {
    const here = params({
      INPUT_CATEGORIES: 'I1;I2',
      OUTPUT_CATEGORIES: 'O1',
      RETURN_TO_SCALE: 'CRS;VRS',
      NON_DISCRETIONARY_CATEGORIES: 'I1; I2',
      ABS_WEIGHT_RESTRICTIONS: 'I1 <= 0.5; O1 >= 1',
      PRICE_RATIO_RESTRICTIONS: 'I1/I2 <= 5',
      USE_SUPER_EFFICIENCY: 'yes',
      CATEGORICAL_CATEGORY: 'X',
    });
    const file = makeParameters({
      INPUT_CATEGORIES: ' I2 ; I1;',
      OUTPUT_CATEGORIES: 'O1',
      DEA_FORM: 'env',
      RETURN_TO_SCALE: 'Both',
      ORIENTATION: 'input',
      NON_DISCRETIONARY_CATEGORIES: 'I2;I1;I1',
      ABS_WEIGHT_RESTRICTIONS: '1 <= O1;I1<=.50',
      PRICE_RATIO_RESTRICTIONS: 'I1 / I2 <= 5.0',
      USE_SUPER_EFFICIENCY: 'True',
      MULTIPLIER_MODEL_TOLERANCE: '0.0',
      CATEGORICAL_CATEGORY: 'X',
      MODEL_TYPE: ' ',
      MISSING_VALUES: 'Leave Out',
    });
    const loaded = normalizeLoaded(file, ['I1', 'I2', 'O1', 'X']);
    expect(loaded.warnings).toEqual([]);
    expect(settingsKey(loaded.params)).toBe(settingsKey(here));
    expect(settingsKey(file)).toBe(settingsKey(here));
  });

  test('a tolerance that is not valid is a change from 0', () => {
    const all = ['0', 'abc', '', '-1', 'nan'].map((value) => settingsKey(params({ MULTIPLIER_MODEL_TOLERANCE: value })));
    expect(new Set(all).size).toBe(all.length);
  });

  test('a categorical variable that is also an input is not taken for none', () => {
    expect(settingsKey(params({ CATEGORICAL_CATEGORY: 'I1' }))).not.toBe(settingsKey(params()));
  });

  test('marks and restrictions, also while a line is half typed, until they are undone', () => {
    const run = params();
    const marked = setFlag(run, 'WEAKLY_DISPOSAL_CATEGORIES', 'I1', true);
    expect(settingsKey(marked)).not.toBe(settingsKey(run));
    expect(settingsKey(setFlag(marked, 'WEAKLY_DISPOSAL_CATEGORIES', 'I1', false))).toBe(settingsKey(run));
    const stored = { ABS_WEIGHT_RESTRICTIONS: '', VIRTUAL_WEIGHT_RESTRICTIONS: '', PRICE_RATIO_RESTRICTIONS: '' };
    const typed = (text: string) => settingsKey(storeTypedLines(run, { ...stored, ABS_WEIGHT_RESTRICTIONS: text }, stored));
    const all = ['I1', 'I1 <=', 'I1 <= 1', 'I1 >= 1', 'I1 <= 12'].map(typed);
    expect(new Set([settingsKey(run), ...all]).size).toBe(all.length + 1);
    expect(typed('\n ')).toBe(settingsKey(run));
  });
});
