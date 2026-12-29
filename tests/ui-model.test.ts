/**
 * The page's model of pyDEA's GUI, without a browser: the data table's rules
 * (src/ui/grid.ts) and the options as parameter changes (src/ui/settings.ts).
 */
import { describe, expect, test } from 'vitest';
import { makeParameters } from '../src/core/index.ts';
import {
  cellKind,
  columnProblem,
  emptyGrid,
  gridFromTable,
  gridToInput,
  gridToSave,
  isUnnamed,
  nameProblems,
  removeColumns,
  setCell,
  setName,
  usableCategories,
} from '../src/ui/grid.ts';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import { readCsvData, readXlsxData } from '../src/io/index.ts';
import type { Grid } from '../src/ui/grid.ts';
import {
  categoricalChoices,
  checkRestrictions,
  defaultParameters,
  dropUnusable,
  fitToData,
  keepDataFields,
  normalizeLoaded,
  setFlag,
  setForm,
  setMeasure,
  setReturnsToScale,
  setRole,
  unavailable,
} from '../src/ui/settings.ts';

const grid = (): Grid => ({
  dmuHeader: 'DMU',
  categories: ['I1', 'I2', 'O1', ''],
  rows: [
    { name: 'A', values: ['1', '0', '3'] },
    { name: 'B', values: ['2', '-1', '4'] },
    { name: '', values: [] },
  ],
});

describe('data table', () => {
  test.each([
    ['1.5', 'valid'],
    [' 2 ', 'valid'],
    ['0', 'zero'],
    ['-0.0', 'zero'],
    ['-1', 'invalid'],
    ['abc', 'invalid'],
    ['', 'empty'],
    ['nan', 'valid'],
  ] as const)('a cell %j is %s (pyDEA is_valid_coeff)', (text, kind) => {
    expect(cellKind(text)).toBe(kind);
  });

  test('a column is usable when its header is valid and every DMU has a value of at least 0', () => {
    const g = grid();
    expect(columnProblem(g, 0)).toBeNull();
    expect(columnProblem(g, 1)).toBe('The column has 1 value that is negative or not a number');
    expect(columnProblem(g, 3)).toBe('A category needs a name');
    expect(usableCategories(g)).toEqual(['I1', 'O1']);
    g.categories[2] = '7';
    expect(columnProblem(g, 2)).toBe('A category name cannot be a number');
  });

  test('empty cells are missing values: the column stays usable unless it has no value at all', () => {
    const g = gridFromTable({
      categories: ['I1', 'I2', 'O1', 'Bad'],
      dmuColumnName: null,
      rows: [
        { dmu: 'A', values: ['', '', 1, ''], line: 2, key: 'string:A' },
        { dmu: 'B', values: [2, '', 3, -1], line: 3, key: 'string:B' },
        { dmu: 'C', values: [0], line: 4, key: 'string:C' },
      ],
      sheet: 'S',
    });
    expect(columnProblem(g, 0)).toBeNull();
    expect(columnProblem(g, 1)).toBe('The column has no data');
    expect(columnProblem(g, 3)).toBe('The column has 1 value that is negative or not a number');
    expect(gridToInput(g).data).toEqual({ dmus: ['A', 'B', 'C'], categories: ['I1', 'O1'], values: [[null, 1], [2, 3], [0, null]] });
  });

  test('the run uses the usable columns of the rows with data, and keeps numeric DMU names', () => {
    const g = gridFromTable({
      categories: ['I1', 'Bad', 'O1'],
      dmuColumnName: null,
      rows: [
        { dmu: 1, values: [1, 'x', 2.5], line: 2, key: 'number:1' },
        { dmu: 'B', values: [true, 3, 0.1], line: 3, key: 'string:B' },
      ],
      sheet: 'S',
    });
    expect(gridToInput(g)).toEqual({
      data: { dmus: ['1', 'B'], categories: ['I1', 'O1'], values: [[1, 2.5], [1, 0.1]] },
      dmuNames: [1, 'B'],
    });
    g.rows[0]!.name = 'One';
    expect(gridToInput(g).dmuNames).toEqual(['One', 'B']);
    expect(gridToSave(g)).toEqual({ header: ['', 'I1', 'Bad', 'O1'], rows: [['One', '1', 'x', '2.5'], ['B', '1', '3', '0.1']] });
  });

  test('typing a value names the row and column as pyDEA does', () => {
    const g = emptyGrid(3, 2);
    expect(setCell(g, 1, 1, '5')).toEqual({ namedRow: 'DMU2', namedColumn: 'Category2' });
    expect(setCell(g, 1, 0, '')).toEqual({});
    expect(g.rows[1]).toEqual({ name: 'DMU2', values: ['', '5'] });
  });

  test('name problems give the table\'s rows, the headings being row 1, and skip empty rows', () => {
    const g = grid();
    g.rows = [
      { name: 'A', values: ['1'] },
      { name: '', values: ['', '  '] },
      { name: ' ', values: ['', '4'] },
      { name: '', values: [] },
      { name: 'A', values: ['5'] },
    ];
    expect(g.rows.map(isUnnamed)).toEqual([false, false, true, false, false]);
    expect(nameProblems(g)).toBe('Row 4 has no DMU name. DMU <A> appears more than once, in rows 2 and 6.');
  });

  test.each(['abc', '"8,5"', '4'])('loading a row without a name makes up none: %s', (value) => {
    const rows = Array.from({ length: 100 }, (_, i) => `D${i},1,1`);
    // on the first page of the table and on a later one
    rows[1] = `,${value},1`;
    rows[60] = `,${value},1`;
    const g = gridFromTable(readCsvData(`DMU,I,O\n${rows.join('\n')}\n`));
    expect([g.rows[1]!.name, g.rows[60]!.name]).toEqual(['', '']);
    expect(nameProblems(g)).toBe('Rows 3 and 62 have no DMU name.');
    // typing a value into the row does name it
    expect(setCell(g, 60, 0, value)).toEqual({ namedRow: 'DMU61' });
  });

  test.each([
    [true, 1],
    [false, 0],
  ])('a %s cell and the number %s are one name until one is typed again, as in pyDEA\'s window', async (flag, number) => {
    const bytes = await writeXlsxFile([['DMU', 'I'], [flag, 2], [number, 4]]).toArrayBuffer();
    const g = gridFromTable(await readXlsxData(bytes));
    expect(nameProblems(g)).toBe('Some DMUs have the same name');
    // typed text is text: no longer the number
    setName(g, 1, String(number));
    expect(nameProblems(g)).toBeNull();
  });

  test('duplicate names and removing columns', () => {
    const g = grid();
    expect(nameProblems(g)).toBeNull();
    g.rows[1]!.name = ' A ';
    expect(nameProblems(g)).toBe('DMU <A> appears more than once, in rows 2 and 3.');
    expect(removeColumns(g, new Set([0, 1]))).toEqual(['I1']);
    expect(g.categories).toEqual(['O1', '']);
    expect(g.rows[0]!.values).toEqual(['3']);
  });
});

describe('options', () => {
  test('a category is an input or an output, never both, and loses its marks when it is neither', () => {
    let p = setRole(defaultParameters(), 'I1', 'input');
    p = setFlag(p, 'NON_DISCRETIONARY_CATEGORIES', 'I1', true);
    p = { ...p, CATEGORICAL_CATEGORY: 'O1' };
    p = setRole(p, 'O1', 'output');
    expect([p.INPUT_CATEGORIES, p.OUTPUT_CATEGORIES, p.CATEGORICAL_CATEGORY]).toEqual(['I1', 'O1', '']);
    p = setRole(p, 'I1', 'output');
    expect([p.INPUT_CATEGORIES, p.OUTPUT_CATEGORIES, p.NON_DISCRETIONARY_CATEGORIES]).toEqual(['', 'O1;I1', 'I1']);
    p = setRole(p, 'I1', null);
    expect([p.OUTPUT_CATEGORIES, p.NON_DISCRETIONARY_CATEGORIES]).toEqual(['O1', '']);
    expect(categoricalChoices(p, ['I1', 'O1', 'C'])).toEqual(['I1', 'C']);
    expect(dropUnusable(setRole(p, 'X', 'input'), ['O1']).INPUT_CATEGORIES).toBe('');
  });

  test('returns to scale: at least one stays ticked', () => {
    let p = defaultParameters();
    p = setReturnsToScale(p, 'VRS', false);
    expect(p.RETURN_TO_SCALE).toBe('VRS');
    p = setReturnsToScale(setReturnsToScale(p, 'NDRS', true), 'CRS', true);
    expect(p.RETURN_TO_SCALE).toBe('CRS;VRS;NDRS');
  });

  test('SBM and the multiplier form turn off what they can\'t combine with', () => {
    let p = { ...defaultParameters(), DEA_FORM: 'multi', MAXIMIZE_SLACKS: 'yes', USE_SUPER_EFFICIENCY: 'yes' };
    p = setMeasure(p, 'SBM');
    expect([p.DEA_FORM, p.MAXIMIZE_SLACKS, p.USE_SUPER_EFFICIENCY]).toEqual(['env', '', '']);
    expect(unavailable(p)).toEqual({ twoPhase: true, superEfficiency: true, multiplier: true, nonOriented: false });
    p = setMeasure({ ...p, ORIENTATION: 'non' }, 'radial');
    expect(p.ORIENTATION).toBe('input');
    p = setForm({ ...p, MAXIMIZE_SLACKS: 'yes' }, 'multi');
    expect(p.MAXIMIZE_SLACKS).toBe('');
    expect(unavailable(p).twoPhase).toBe(true);
    // a box a parameters file ticked can still be unticked
    expect(unavailable({ ...p, MAXIMIZE_SLACKS: 'yes' }).twoPhase).toBe(false);
  });

  test('loading a parameters file: pyDEA\'s warnings and defaults', () => {
    const loaded = makeParameters({
      RETURN_TO_SCALE: 'both',
      ORIENTATION: 'sideways',
      DEA_FORM: 'multi',
      MODEL_TYPE: '',
      MULTIPLIER_MODEL_TOLERANCE: '-1',
      CATEGORICAL_CATEGORY: 'I1',
      INPUT_CATEGORIES: 'I1',
    });
    const { params, warnings } = normalizeLoaded(loaded, ['I1', 'O1']);
    expect(warnings).toEqual([
      'Parameter <ORIENTATION> does not have valid values. It will be set to default',
      'Category: <I1> cannot be chosen as a categorical variable',
      'Value: <-1> is not valid as a multiplier model tolerance',
    ]);
    expect([params.RETURN_TO_SCALE, params.ORIENTATION, params.MODEL_TYPE, params.MULTIPLIER_MODEL_TOLERANCE, params.CATEGORICAL_CATEGORY]).toEqual([
      'CRS;VRS',
      'input',
      'radial',
      '0',
      '',
    ]);
    expect(normalizeLoaded(makeParameters({ RETURN_TO_SCALE: 'XRS', DEA_FORM: 'env', ORIENTATION: 'input', MULTIPLIER_MODEL_TOLERANCE: '0' }), []).warnings).toEqual([
      'Parameter <RETURN_TO_SCALE> does not have valid values. It will be set to default',
    ]);
    // pyDEA's radio buttons: an empty value (older files) selects 'leave
    // out', and a value they can't show is reset, with the warning
    const missing = (value: string) => normalizeLoaded(makeParameters({ RETURN_TO_SCALE: 'VRS', DEA_FORM: 'env', ORIENTATION: 'input', MULTIPLIER_MODEL_TOLERANCE: '0', MISSING_VALUES: value }), []);
    expect([missing('').params.MISSING_VALUES, missing('').warnings]).toEqual(['leave out', []]);
    expect([missing(' Dummy values ').params.MISSING_VALUES, missing(' Dummy values ').warnings]).toEqual(['dummy values', []]);
    expect([missing('leave-out').params.MISSING_VALUES, missing('leave-out').warnings]).toEqual([
      'leave out',
      ['Parameter <MISSING_VALUES> does not have valid values. It will be set to default'],
    ]);
  });

  test('loading with and without data', () => {
    const loaded = makeParameters({ INPUT_CATEGORIES: 'I1;X', OUTPUT_CATEGORIES: 'O1', NON_DISCRETIONARY_CATEGORIES: 'X; I1', ORIENTATION: 'output', DATA_FILE: 'a.csv' });
    expect(fitToData(loaded, ['I1', 'O1'])).toMatchObject({ INPUT_CATEGORIES: 'I1', NON_DISCRETIONARY_CATEGORIES: 'I1' });
    const current = makeParameters({ INPUT_CATEGORIES: 'Z', DATA_FILE: 'b.csv', ORIENTATION: 'input' });
    expect(keepDataFields(loaded, current)).toMatchObject({ INPUT_CATEGORIES: 'Z', OUTPUT_CATEGORIES: '', DATA_FILE: 'b.csv', ORIENTATION: 'output' });
  });

  test('weight restrictions are checked line by line', () => {
    const usable = ['I1', 'I2', 'O1'];
    const abs = checkRestrictions('I1 <= 0.6\n\n  0.01 <= O1  \nI1/I2 <= 5\nNope >= 1\nI1 = 2', 'ABS_WEIGHT_RESTRICTIONS', usable);
    expect(abs.value).toBe('I1 <= 0.6; 0.01 <= O1');
    expect(abs.lines.map((l) => l.error)).toEqual([
      undefined,
      undefined,
      undefined,
      'Constraint I1/I2 <= 5 is a price ratio constraint. Use absolute weight restriction type constraint instead.',
      'Incorrect constraint, category does not exist: Nope >= 1',
      'Unexpected constraint type, supported types >= and <=',
    ]);
    const ratio = checkRestrictions('I1/I2 <= 5\nI1 <= 1', 'PRICE_RATIO_RESTRICTIONS', usable);
    expect(ratio.value).toBe('I1/I2 <= 5');
    expect(ratio.lines[1]!.error).toBe('Constraint I1 <= 1 is not a price ratio constraint');
  });
});
