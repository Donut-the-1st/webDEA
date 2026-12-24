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
  unheadedLetters,
  usableCategories,
} from '../src/ui/grid.ts';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import { dataFileBytes, readCsvData, readDataFile, readXlsxData } from '../src/io/index.ts';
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
      columns: [2, 3, 4, 5],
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
      columns: [2, 3, 4],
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
    expect(gridToSave(g)).toEqual({ header: ['', 'I1', 'Bad', 'O1'], rows: [['One', '1', 'x', '2.5'], ['B', true, '3', '0.1']] });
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
    expect(g.rows.map((_, r) => isUnnamed(g, r))).toEqual([false, false, true, false, false]);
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

describe('columns with values but no heading', () => {
  const file = () => gridFromTable(readCsvData('DMU,I,,O\nA,2,5,1\nB,4,1,3\n,,,,Source:,Stats NZ\n'));
  const input = (g: Grid) => gridToInput(g).data;

  test('can\'t be used, and reach neither the run nor the name check until a heading is typed', () => {
    const g = file();
    expect(g.categories).toEqual(['I', '', 'O', '', '']);
    expect(g.fileLetters).toEqual([undefined, 'C', undefined, 'E', 'F']);
    expect(columnProblem(g, 1)).toBe('A category needs a name');
    expect(input(g)).toEqual({ dmus: ['A', 'B'], categories: ['I', 'O'], values: [[2, 1], [4, 3]] });
    expect(nameProblems(g)).toBeNull();
    expect(isUnnamed(g, 2)).toBe(false);

    g.categories[3] = 'Note';
    expect(isUnnamed(g, 2)).toBe(true);
    expect(nameProblems(g)).toBe('Row 4 has no DMU name.');
    g.categories[3] = '  ';
    expect(isUnnamed(g, 2)).toBe(false);
    expect(nameProblems(g)).toBeNull();

    g.categories[1] = 'New';
    expect(usableCategories(g)).toEqual(['I', 'New', 'O']);
    expect(input(g)).toEqual({ dmus: ['A', 'B'], categories: ['I', 'New', 'O'], values: [[2, 5, 1], [4, 1, 3]] });
  });

  test('the columns still to be named: no heading, and a value', () => {
    const g = gridFromTable(readCsvData('DMU,I,,,,O\nA,2,5,6,7,1\n'));
    expect(unheadedLetters(g)).toEqual(['C', 'D', 'E']);
    g.categories[1] = 'J';
    setCell(g, 0, 2, '');
    expect(unheadedLetters(g)).toEqual(['E']);
    g.categories[1] = ' ';
    removeColumns(g, new Set([3]));
    expect(unheadedLetters(g)).toEqual(['C']);
  });

  test.each([
    ['with a heading', 'J', ['I', 'J', 'O'], [[2, 7, 1], [4, 8, 3]]],
    ['without a heading', '', ['I', 'O'], [[2, 1], [4, 3]]],
  ])('removing a middle column %s keeps every other column\'s values', (_, heading, categories, values) => {
    const g = gridFromTable(readCsvData(`DMU,I,X,${heading},O\nA,2,9,7,1\nB,4,9,8,3\n`));
    removeColumns(g, new Set([1]));
    expect(input(g)).toEqual({ dmus: ['A', 'B'], categories, values });
  });

  test('removing a column keeps the letters and cell types of the others', async () => {
    const bytes = await writeXlsxFile([['DMU', 'I', 'X', null], ['A', 2, 9, true]]).toArrayBuffer();
    const g = gridFromTable(await readXlsxData(bytes));
    removeColumns(g, new Set([1]));
    expect(g.fileLetters).toEqual([undefined, 'D']);
    expect(gridToSave(g).rows).toEqual([['A', '2', true]]);
  });

  test('saved, they read back the same', async () => {
    const g = file();
    const bytes = await dataFileBytes('d.csv', gridToSave(g));
    const back = gridFromTable(await readDataFile('d.csv', bytes));
    expect([back.categories, back.fileLetters]).toEqual([g.categories, g.fileLetters]);
    expect(gridToSave(back)).toEqual({ header: ['DMU', ...g.categories], rows: [['A', '2', '5', '1', '', ''], ['B', '4', '1', '3', '', ''], ['', '', '', '', 'Source:', 'Stats NZ']] });
  });

  const date = (value: Date, format: string) => ({ value, type: Date, format });
  const typed = async () => {
    const bytes = await writeXlsxFile([
      ['DMU', 'I', null],
      ['A', 1, date(new Date(Date.UTC(2025, 2, 4)), 'yyyy-mm-dd')],
      ['B', 1, date(new Date(Date.UTC(1899, 11, 30, 13, 30)), 'hh:mm:ss')],
      ['C', 1, true],
      ['D', 1, false],
    ]).toArrayBuffer();
    return gridFromTable(await readXlsxData(bytes));
  };

  test('dates, times and TRUE/FALSE show as text, and xlsx keeps their type', async () => {
    const g = await typed();
    expect(g.rows.map((r) => r.values[1])).toEqual(['2025-03-04 00:00:00', '1899-12-30 13:30:00', '1', '0']);
    const saved = await dataFileBytes('d.xlsx', gridToSave(g));
    const back = await readDataFile('d.xlsx', saved);
    expect(back.categories).toEqual(['I', '']);
    expect(back.rows.map((r) => r.values[1])).toEqual([new Date(Date.UTC(2025, 2, 4)), new Date(Date.UTC(1899, 11, 30, 13, 30)), true, false]);
  });

  test('a retyped cell is saved as typed, and csv holds the text shown', async () => {
    const g = await typed();
    expect(new TextDecoder().decode(await dataFileBytes('d.csv', gridToSave(g)))).toBe(
      'DMU,I,\nA,1,2025-03-04 00:00:00\nB,1,1899-12-30 13:30:00\nC,1,1\nD,1,0\n',
    );
    g.categories[1] = 'T';
    setCell(g, 2, 1, '1');
    expect(gridToSave(g).rows[2]).toEqual(['C', '1', '1']);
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
