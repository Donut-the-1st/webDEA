/**
 * The page's model of pyDEA's GUI, without a browser: the data table's rules
 * (src/ui/grid.ts) and the options as parameter changes (src/ui/settings.ts).
 */
import { describe, expect, test } from 'vitest';
import { chosenCategories, makeParameters, renameCategories, runDea } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import {
  badChosenCells,
  categoryNames,
  cellKind,
  chosenColumnProblem,
  columnNames,
  claimColumn,
  claimNames,
  namesTaken,
  columnProblem,
  emptyGrid,
  gridFromTable,
  gridToInput,
  headerNames,
  gridToSave,
  isUnnamed,
  markedProblem,
  nameProblems,
  addColumns,
  describeRepeatedHeadings,
  letterOf,
  namesBefore,
  removeColumns,
  setCell,
  setName,
  unheadedLetters,
  usableCategories,
} from '../src/ui/grid.ts';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import { dataFileBytes, describeBadCells, readCsvData, readDataFile, readXlsxData } from '../src/io/index.ts';
import type { Grid } from '../src/ui/grid.ts';
import {
  advancedOptions,
  blockedReasons,
  chosenNames,
  describeKept,
  categoricalChoices,
  checkRestrictions,
  leaveOutRestrictions,
  followEdit,
  renameInText,
  restrictionsText,
  storeTypedLines,
  defaultParameters,
  dropUnusable,
  fitToData,
  keepDataFields,
  missingFromData,
  normalizeLoaded,
  setFlag,
  setForm,
  setMeasure,
  setReturnsToScale,
  setRole,
  unavailable,
  withPlace,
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
    // pyDEA's is_valid_coeff: only finite numbers
    ['nan', 'invalid'],
    ['inf', 'invalid'],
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

  test('a column is named by its letter in the file, also after others are added and removed', () => {
    // the table starts in column B, and column E is empty
    const g = gridFromTable(readCsvData(',DMU,I,,,O\n,A,2,5,,1\n,B,4,1,,3\n'));
    const letters = () => g.categories.map((_, c) => letterOf(g, c));
    expect(letters()).toEqual(['C', 'D', 'F']);
    addColumns(g, 2);
    expect(letters()).toEqual(['C', 'D', 'F', 'G', 'H']);
    removeColumns(g, new Set([0, 3]));
    expect(letters()).toEqual(['D', 'F', 'H']);
    addColumns(g, 1);
    expect(letters()).toEqual(['D', 'F', 'H', 'I']);
    // a value typed beside the last column adds one too
    setCell(g, 0, 4, '1');
    expect(letters()).toEqual(['D', 'F', 'H', 'I', 'J']);
    // a table that is typed has the letters it would have in a file
    const typed = emptyGrid(2, 2);
    addColumns(typed, 1);
    expect([0, 1, 2].map((c) => letterOf(typed, c))).toEqual(['B', 'C', 'D']);
  });

  test('the messages about a chosen column have its letter in the file', () => {
    const g = gridFromTable(readCsvData(',DMU,I,,O\n,A,2,5,1\n,B,4,1,3\n'));
    claimNames(g, []);
    g.categories[1] = 'New';
    const roles = [null, 'input', 'output'] as const;
    claimNames(g, roles);
    g.categories[1] = '';
    claimNames(g, roles);
    expect(chosenColumnProblem(g, roles)).toBe('Column D is chosen, but it has no heading.');
    g.categories[1] = '7';
    expect(chosenColumnProblem(g, roles)).toBe("Column D is chosen, but its heading <7> can't be used.");
    g.categories[1] = 'Staff';
    const renames = claimNames(g, roles);
    const texts = { ABS_WEIGHT_RESTRICTIONS: 'Staff <= 1', VIRTUAL_WEIGHT_RESTRICTIONS: '', PRICE_RATIO_RESTRICTIONS: '' };
    expect(leaveOutRestrictions({ params: makeParameters({}), texts, lines: null }, namesTaken(g, roles, renames), g).messages).toEqual([
      'The weight restriction <Staff <= 1> was left out, because column D is now called Staff. Write it again if it is meant for this column.',
    ]);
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

  test('a blocked option has a reason', () => {
    const sbm = 'Not available with SBM';
    const reasons = (values: Partial<Record<string, string>>) => blockedReasons({ ...defaultParameters(), ...values });
    expect(reasons({})).toEqual({});
    expect(reasons({ MODEL_TYPE: 'SBM' })).toEqual({ twoPhase: sbm, superEfficiency: sbm, multiplier: sbm });
    expect(reasons({ DEA_FORM: 'multi' })).toEqual({ twoPhase: 'Needs the envelopment form' });
    // a parameters file can have both: two phase would still be blocked in the envelopment form
    expect(reasons({ MODEL_TYPE: 'SBM', DEA_FORM: 'multi' })).toEqual({ twoPhase: sbm, superEfficiency: sbm });
  });

  test('exactly the blocked options have a reason', () => {
    for (const MODEL_TYPE of ['radial', 'SBM', ' SBM ', '']) {
      for (const DEA_FORM of ['env', 'multi']) {
        for (const MAXIMIZE_SLACKS of ['', 'yes']) {
          for (const USE_SUPER_EFFICIENCY of ['', 'yes']) {
            const p = { ...defaultParameters(), MODEL_TYPE, DEA_FORM, MAXIMIZE_SLACKS, USE_SUPER_EFFICIENCY };
            const off = unavailable(p);
            const reasons = blockedReasons(p);
            for (const name of ['twoPhase', 'superEfficiency', 'multiplier'] as const) expect([name, name in reasons]).toEqual([name, off[name]]);
          }
        }
      }
    }
  });

  test('only an error about the tolerance gets its place on the page', () => {
    const place = 'Change Multiplier tolerance under Advanced options on the Parameters tab.';
    expect(withPlace('Parameter <MULTIPLIER_MODEL_TOLERANCE> must be a number, not <a>')).toBe(`Parameter <MULTIPLIER_MODEL_TOLERANCE> must be a number, not <a>. ${place}`);
    expect(withPlace('Category <MULTIPLIER_MODEL_TOLERANCE> does not exist')).toBe('Category <MULTIPLIER_MODEL_TOLERANCE> does not exist');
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
    const abs = checkRestrictions('I1 <= 0.6\n\n  0.01 <= O1  \nI1/I2 <= 5\nNope >= 1\nI1 = 2', 'ABS_WEIGHT_RESTRICTIONS', usable, usable);
    expect(abs.value).toBe('I1 <= 0.6; 0.01 <= O1; I1/I2 <= 5; Nope >= 1; I1 = 2');
    expect(abs.lines.map((l) => l.error)).toEqual([
      undefined,
      undefined,
      undefined,
      'This is a price ratio. Move it to the price ratio restrictions.',
      'There is no column called Nope.',
      'Unexpected constraint type, supported types >= and <=',
    ]);
    const ratio = checkRestrictions('I1/I2 <= 5\nI1 <= 1', 'PRICE_RATIO_RESTRICTIONS', usable, usable);
    expect(ratio.value).toBe('I1/I2 <= 5; I1 <= 1');
    expect(ratio.lines[1]!.error).toBe('This is not a price ratio. Move it to the absolute or virtual restrictions.');
  });

  test('a line is marked if its column is not chosen', () => {
    const { lines, value } = checkRestrictions('I1 <= 1\nI2 <= 1', 'ABS_WEIGHT_RESTRICTIONS', ['I1', 'I2', 'O1'], ['I1', 'O1']);
    expect(lines).toEqual([{ text: 'I1 <= 1' }, { text: 'I2 <= 1', error: 'I2 is not chosen as an input or output.' }]);
    expect(value).toBe('I1 <= 1; I2 <= 1');
  });

  test('a line can have several restrictions, as the parameters separate them by semicolons', () => {
    const { lines, value } = checkRestrictions('I1 <= 1; A <= 2;; B <= 3 ;\n ; \nO1 <= 1;I1 >= 0', 'ABS_WEIGHT_RESTRICTIONS', ['I1', 'O1'], ['I1', 'O1']);
    expect(lines.map((l) => l.error)).toEqual(['There is no column called A. There is no column called B.', undefined, undefined]);
    expect(value).toBe('I1 <= 1; A <= 2; B <= 3; O1 <= 1; I1 >= 0');
  });
});

describe('the message about the choices kept for another file', () => {
  test('names the columns kept, and those that the file does not have', () => {
    expect(describeKept(['Staff', 'Beds'], ['Nurses'])).toBe('Kept your choices for Staff and Beds. Not in this file: Nurses.');
    expect(describeKept(['Staff'], [])).toBe('Kept your choices for Staff.');
    expect(describeKept(['Staff'], ['Beds'], 'the pasted table')).toBe('Kept your choices for Staff. Not in the pasted table: Beds.');
  });

  test('names three of a long list', () => {
    expect(describeKept(['A', 'B', 'C'], ['D', 'E', 'F', 'G'])).toBe('Kept your choices for A, B and C. Not in this file: D, E, F and 1 more.');
  });

  test('the chosen columns are the inputs, the outputs and the categorical variable', () => {
    const params = { ...defaultParameters(), INPUT_CATEGORIES: 'B;A', OUTPUT_CATEGORIES: 'O' };
    expect(chosenNames(params)).toEqual(['B', 'A', 'O']);
    expect(chosenNames({ ...params, CATEGORICAL_CATEGORY: 'K' })).toEqual(['B', 'A', 'O', 'K']);
    // a parameters file can name a column twice
    expect(chosenNames({ ...params, OUTPUT_CATEGORIES: 'A;O', CATEGORICAL_CATEGORY: 'O' })).toEqual(['B', 'A', 'O']);
  });
});

describe('advanced options that are on', () => {
  const on = (values: Partial<Record<string, string>>) => advancedOptions({ ...defaultParameters(), ...values });

  test('none by default, whatever the basic settings', () => {
    expect(on({})).toEqual([]);
    expect(on({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', RETURN_TO_SCALE: 'CRS;NIRS', ORIENTATION: 'both', DATA_FILE: 'a.csv' })).toEqual([]);
  });

  test.each<[string, Partial<Record<string, string>>, string[]]>([
    ['measure', { MODEL_TYPE: 'SBM' }, ['SBM']],
    ['form', { DEA_FORM: 'multi' }, ['Multiplier form']],
    ['tolerance', { DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: ' 0.01 ' }, ['Multiplier form', 'Tolerance 0.01']],
    ['tolerance 0', { DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: '0.0' }, ['Multiplier form']],
    ['empty tolerance', { DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: '' }, ['Multiplier form']],
    ['tolerance without the multiplier form', { MULTIPLIER_MODEL_TOLERANCE: '0.01' }, []],
    ['two phase', { MAXIMIZE_SLACKS: 'yes' }, ['Two phase']],
    ['super efficiency', { USE_SUPER_EFFICIENCY: 'yes' }, ['Super efficiency']],
    ['peel the onion', { PEEL_THE_ONION: 'yes' }, ['Peel the onion']],
    ['missing values', { MISSING_VALUES: 'Dummy values' }, ['Dummy values']],
    ['missing values, not set', { MISSING_VALUES: '' }, []],
    ['categorical variable', { CATEGORICAL_CATEGORY: 'Size' }, ['Categorical: Size']],
    ['one non-discretionary', { NON_DISCRETIONARY_CATEGORIES: 'I1' }, ['1 non-discretionary column']],
    ['two non-discretionary', { NON_DISCRETIONARY_CATEGORIES: 'I1; I2' }, ['2 non-discretionary columns']],
    ['one weakly disposable', { WEAKLY_DISPOSAL_CATEGORIES: 'I1' }, ['1 weakly disposable column']],
    ['two weakly disposable', { WEAKLY_DISPOSAL_CATEGORIES: 'I1; I2' }, ['2 weakly disposable columns']],
    ['one restriction', { VIRTUAL_WEIGHT_RESTRICTIONS: 'I1 <= 1' }, ['1 weight restriction']],
    ['restrictions of all kinds', { ABS_WEIGHT_RESTRICTIONS: 'I1 <= 1; I2 <= 1', PRICE_RATIO_RESTRICTIONS: 'I1/I2 <= 1' }, ['3 weight restrictions']],
  ])('%s', (_, values, texts) => {
    expect(on(values)).toEqual(texts);
  });

  test('in this order', () => {
    expect(
      on({
        MODEL_TYPE: 'SBM',
        DEA_FORM: 'multi',
        MULTIPLIER_MODEL_TOLERANCE: '0.01',
        MAXIMIZE_SLACKS: 'yes',
        USE_SUPER_EFFICIENCY: 'yes',
        PEEL_THE_ONION: 'yes',
        MISSING_VALUES: 'dummy values',
        CATEGORICAL_CATEGORY: 'Size',
        NON_DISCRETIONARY_CATEGORIES: 'I1',
        WEAKLY_DISPOSAL_CATEGORIES: 'I1;I2',
        ABS_WEIGHT_RESTRICTIONS: 'I1 <= 1',
      }),
    ).toEqual([
      'SBM', 'Multiplier form', 'Tolerance 0.01', 'Two phase', 'Super efficiency', 'Peel the onion', 'Dummy values', 'Categorical: Size',
      '1 non-discretionary column', '2 weakly disposable columns', '1 weight restriction',
    ]);
  });
});

describe('bad cells (pyDEA describe_bad_cells)', () => {
  const rows = [['A', 2, 5], ['D', 3, '8,5']];

  test('names the DMU, value and category, only in the columns used', () => {
    expect(describeBadCells(['I1', 'I2'], rows, ['I1', 'I2'])).toBe(
      'DMU <D> has <8,5> for category <I2>, which is not a number. Correct it, or stop using I2.',
    );
    expect(describeBadCells(['I1', 'I2'], rows, ['I1'])).toBeNull();
  });

  test('names each category once in what to do', () => {
    expect(describeBadCells(['I1', 'I1'], [['A', -1, 'x']], ['I1'])).toMatch(/ Correct them, or stop using I1\.$/);
  });

  test.each([
    [-5, 'DMU <A> has the value -5.0 for category <I>. Values must not be negative.'],
    ['-5', 'DMU <A> has the value -5 for category <I>. Values must not be negative.'],
    [Number.NaN, 'DMU <A> has the value nan for category <I>. Values must be finite numbers.'],
    [Number.NEGATIVE_INFINITY, 'DMU <A> has the value -inf for category <I>. Values must be finite numbers.'],
    ['inf', 'DMU <A> has the value inf for category <I>. Values must be finite numbers.'],
    ['a \n  b', 'DMU <A> has <a b> for category <I>, which is not a number.'],
    ['x'.repeat(81), `DMU <A> has <${'x'.repeat(79)}…> for category <I>, which is not a number.`],
  ])('%j', (value, sentence) => {
    expect(describeBadCells(['I'], [['A', value]], ['I'])).toBe(`${sentence} Correct it, or stop using I.`);
  });

  test.each([0, '0', '', '  ', null, '1e3', ' 5 ', '1_000'])('%j is not bad', (value) => {
    expect(describeBadCells(['I'], [['A', value]], ['I'])).toBeNull();
  });

  test('the first three are listed, the others counted, and the categories in column order', () => {
    const five = [['A', 'x', 'y'], ['B', 1, 'z'], ['C', 'u', 'v']];
    expect(describeBadCells(['I1', 'I2'], five, ['I2', 'I1'])).toBe(
      'DMU <A> has <x> for category <I1>, which is not a number. DMU <A> has <y> for category <I2>, which is not a number. ' +
        'DMU <B> has <z> for category <I2>, which is not a number. There are 2 more like this. Correct them, or stop using I1, I2.',
    );
    expect(describeBadCells(['I1', 'I2'], five.slice(0, 2).concat([['C', 1, 'v']]), ['I1', 'I2'])).toContain(' There is 1 more like this.');
  });
});

describe('chosen columns', () => {
  type Use = 'input' | 'output' | 'categorical' | null;
  const load = (csv: string) => {
    const g = gridFromTable(readCsvData(csv));
    claimNames(g, []);
    return g;
  };
  const names = (g: Grid) => g.categories.map((_, c) => g.names?.[c]?.held ? g.names[c]!.name : '');

  test('of two columns with one heading the first has the name, until it is renamed', () => {
    const g = load('DMU,A,H,H\nX,1,2,3\n');
    expect(names(g)).toEqual(['A', 'H', '']);
    expect(columnProblem(g, 1)).toBeNull();
    expect(columnProblem(g, 2)).toBe('Another category has this name');
    g.categories[1] = 'J';
    // neither is chosen, so no restriction follows the new name
    expect(claimNames(g, [])).toEqual([]);
    expect(names(g)).toEqual(['A', 'J', 'H']);
  });

  test('a column that is not chosen lets go of its name when it can\'t be used', () => {
    const g = load('DMU,H,H\nX,abc,3\n');
    expect(names(g)).toEqual(['', 'H']);
    expect(categoryNames(g)).toEqual(['H']);
  });

  test('a chosen column keeps its name through an empty and a repeated heading, and the name stays taken', () => {
    const g = load('DMU,I1,I2,O\nX,1,2,3\n');
    const roles: Use[] = ['input', 'input', 'output'];
    g.categories[1] = '';
    expect(claimNames(g, roles)).toEqual([]);
    expect(chosenColumnProblem(g, roles)).toBe('Column C is chosen, but it has no heading.');
    expect(markedProblem(g, 1, 'input')).toBe('heading');
    // another column can't take the kept name
    g.categories.push('I2');
    g.rows[0]!.values.push('4');
    claimNames(g, roles);
    expect(columnProblem(g, 3)).toBe('Another category has this name');
    g.categories[1] = 'I1';
    claimNames(g, roles);
    expect(chosenColumnProblem(g, roles)).toBe('Column C is chosen, but its heading <I1> can\'t be used.');
    g.categories[0] = '7';
    claimNames(g, roles);
    expect(chosenColumnProblem(g, roles)).toBe(
      'Column B is chosen, but its heading <7> can\'t be used. Column C is chosen, but its heading <I1> can\'t be used.',
    );
    g.categories[0] = 'L';
    g.categories[1] = 'M';
    expect(claimNames(g, roles)).toEqual([['I1', 'L'], ['I2', 'M']]);
    expect(names(g)).toEqual(['L', 'M', 'O', 'I2']);
    expect(chosenColumnProblem(g, roles)).toBeNull();
    // unticked, a column can give its name up
    expect(markedProblem(g, 1, null)).toBeNull();
  });

  test('a chosen column with a bad or emptied cell is marked, and its bad cells are described as typed or as loaded', () => {
    const g = load('DMU,I,O\nX,-5,3\nY,2,4\n');
    expect(columnProblem(g, 0)).not.toBeNull();
    const roles: Use[] = ['input', 'output'];
    claimColumn(g, 'I');
    claimNames(g, roles);
    expect(markedProblem(g, 0, 'input')).toBe('cells');
    expect(markedProblem(g, 0, null)).toBeNull();
    expect(badChosenCells(g, roles)).toBe('DMU <X> has the value -5.0 for category <I>. Values must not be negative. Correct it, or stop using I.');
    setCell(g, 0, 0, '-5');
    expect(badChosenCells(g, roles)).toContain('has the value -5 for');
    expect(badChosenCells(g, [null, 'output'])).toBeNull();
    setCell(g, 0, 0, '');
    setCell(g, 1, 0, '');
    claimNames(g, roles);
    // no values: not marked, and the run is given the column, to report them as missing
    expect(markedProblem(g, 0, 'input')).toBeNull();
    expect(gridToInput(g).data).toEqual({ dmus: ['X', 'Y'], categories: ['I', 'O'], values: [[null, 3], [null, 4]] });
  });

  test('a date cell is shown as pyDEA shows it', async () => {
    const bytes = await writeXlsxFile([['DMU', 'I'], ['A', { value: new Date(Date.UTC(2025, 2, 4)), type: Date, format: 'yyyy-mm-dd' }]]).toArrayBuffer();
    const g = gridFromTable(await readXlsxData(bytes));
    claimColumn(g, 'I');
    expect(badChosenCells(g, ['input'])).toBe('DMU <A> has <2025-03-04> for category <I>, which is not a number. Correct it, or stop using I.');
  });

  test('a name that a changed cell frees goes to the column that waits for it at once, as in pyDEA', () => {
    const g = load('DMU,A,B,C\nX,1,2,3\n');
    const roles: Use[] = ['input', null, null];
    g.categories[0] = 'C';
    claimNames(g, roles);
    expect(chosenColumnProblem(g, roles)).toBe('Column B is chosen, but its heading <C> can\'t be used.');
    // the column that has the name lets go of it
    setCell(g, 0, 2, 'x');
    expect(claimNames(g, roles, [2])).toEqual([['A', 'C']]);
    expect(names(g)).toEqual(['C', 'B', '']);
    expect(chosenColumnProblem(g, roles)).toBeNull();
    expect(claimNames(g, roles)).toEqual([]);
    // the edited column takes its name back once it can be used
    setCell(g, 0, 1, 'x');
    claimNames(g, roles, [1]);
    expect(names(g)).toEqual(['C', '', '']);
    setCell(g, 0, 1, '2');
    claimNames(g, roles, [1]);
    expect(names(g)).toEqual(['C', 'B', '']);
  });

  test('a changed cell passes a freed name on through columns that wait for each other, and gives nothing else out', () => {
    const g = load('DMU,A,B,C,D\nX,1,2,3,4\n');
    const roles: Use[] = ['input', 'output', null, null];
    // the first waits for the name of the second, which waits for that of the third
    g.categories[0] = 'B';
    g.categories[1] = 'C';
    expect(claimNames(g, roles)).toEqual([]);
    // a column that no other waits for gives its name up to nobody
    setCell(g, 0, 3, '-1');
    expect(claimNames(g, roles, [3])).toEqual([]);
    expect(names(g)).toEqual(['A', 'B', 'C', '']);
    setCell(g, 0, 2, '');
    expect(claimNames(g, roles, [2])).toEqual([['A', 'B'], ['B', 'C']]);
    expect(names(g)).toEqual(['B', 'C', '', '']);
  });

  test('a freed name goes to the first column that wants it', () => {
    const g = load('DMU,H1,M,X\nA,1,2,3\n');
    const roles: Use[] = ['input', 'input', null];
    g.categories[0] = 'M';
    g.categories[2] = 'M';
    claimNames(g, roles);
    g.categories[1] = 'H2';
    claimNames(g, roles);
    // to the chosen column before the edited one, not the unchosen one after it
    expect(names(g)).toEqual(['M', 'H2', '']);
  });

  /** Types headings one after the other, as [column, heading], and renames in the parameters as the page does. */
  const typeHeadings = (g: Grid, roles: Use[], params: ReturnType<typeof makeParameters>, typed: [number, string][]) => {
    for (const [c, heading] of typed) {
      g.categories[c] = heading;
      params = renameCategories(params, claimNames(g, roles));
    }
    return params;
  };
  const marks = (g: Grid, roles: Use[]) => roles.map((use, c) => markedProblem(g, c, use));

  test.each([[[0, 1]], [[1, 0]]])('swapped headings rename both columns, typed in the order %j', (order) => {
    const g = load('DMU,I1,O1\nA,2,1\nB,4,3\n');
    const roles: Use[] = ['input', 'output'];
    const loaded = makeParameters({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1' });
    const typed = order.map((c): [number, string] => [c, ['O1', 'I1'][c]!]);
    // repeated: nothing changes yet
    let params = typeHeadings(g, roles, loaded, typed.slice(0, 1));
    expect(names(g)).toEqual(['I1', 'O1']);
    expect(marks(g, roles)).toEqual([0, 1].map((c) => (c === order[0] ? 'heading' : null)));
    expect(params).toEqual(loaded);
    params = typeHeadings(g, roles, params, typed.slice(1));
    expect(names(g)).toEqual(['O1', 'I1']);
    expect(marks(g, roles)).toEqual([null, null]);
    expect(chosenColumnProblem(g, roles)).toBeNull();
    expect(params).toEqual({ ...loaded, INPUT_CATEGORIES: 'O1', OUTPUT_CATEGORIES: 'I1' });
  });

  test.each([[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]])('a circle of three headings is all taken, typed in the order %i, %i, %i', (...order) => {
    for (const headings of [['I2', 'O1', 'I1'], ['O1', 'I1', 'I2']]) {
      const g = load('DMU,I1,I2,O1\nA,2,5,1\n');
      const roles: Use[] = ['input', 'input', 'output'];
      const loaded = makeParameters({ INPUT_CATEGORIES: 'I1; I2', OUTPUT_CATEGORIES: 'O1' });
      const params = typeHeadings(g, roles, loaded, order.map((c) => [c, headings[c]!]));
      expect(names(g)).toEqual(headings);
      expect(marks(g, roles)).toEqual([null, null, null]);
      expect(params).toEqual({ ...loaded, INPUT_CATEGORIES: `${headings[0]}; ${headings[1]}`, OUTPUT_CATEGORIES: headings[2] });
    }
  });

  test.each([[[0, 1]], [[1, 0]]])('a swap with a column that is not chosen, typed in the order %j', (order) => {
    const g = load('DMU,I1,I2,O1\nA,2,5,1\n');
    const roles: Use[] = ['input', null, 'output'];
    const params = typeHeadings(g, roles, makeParameters({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1' }), order.map((c) => [c, ['I2', 'I1'][c]!]));
    expect(names(g)).toEqual(['I2', 'I1', 'O1']);
    expect(params.INPUT_CATEGORIES).toBe('I2');
    expect(columnProblem(g, 1)).toBeNull();
    expect(chosenColumnProblem(g, roles)).toBeNull();
  });

  test('a repeated heading beside a circle stays marked, and does not hold the circle up', () => {
    const g = load('DMU,X,I1,O1,H,H\nA,1,2,1,1,1\n');
    const roles: Use[] = ['input', 'input', 'output', null, null];
    const loaded = makeParameters({ INPUT_CATEGORIES: 'X; I1', OUTPUT_CATEGORIES: 'O1' });
    // the first column wants a name of the circle too
    const params = typeHeadings(g, roles, loaded, [[0, 'O1'], [1, 'O1'], [2, 'I1']]);
    expect(names(g)).toEqual(['X', 'O1', 'I1', 'H', '']);
    expect(marks(g, roles)).toEqual(['heading', null, null, null, null]);
    expect(chosenColumnProblem(g, roles)).toBe("Column B is chosen, but its heading <O1> can't be used.");
    expect(params).toEqual({ ...loaded, INPUT_CATEGORIES: 'X; O1', OUTPUT_CATEGORIES: 'I1' });
  });

  test.each([
    ['DMU,I1,O1,I1\nA,1,2,3\n', ['I1', 'O1'], ['Columns B and D are both called I1. Column B is used.']],
    ['DMU,I1,O1,I1,I1\nA,1,2,3,4\n', ['I1', 'O1'], ['Columns B, D and E are all called I1. Column B is used.']],
    // the first that can be used, in the letters of the file
    [',DMU,I1,O1, I1\n,A,x,2,3\n', ['I1', 'O1', 'I1'], ['Columns C and E are both called I1. Column E is used.']],
    // none can be used
    ['DMU,I1,O1,I1\nA,x,2,-3\n', ['I1', 'O1'], ['Columns B and D are both called I1.']],
    ['DMU,I1,O1,I1,O1\nA,1,2,3,4\n', ['I1', 'O1'], ['Columns B and D are both called I1. Column B is used.', 'Columns C and E are both called O1. Column C is used.']],
    // a repeated heading that the parameters do not name
    ['DMU,I1,O1,X,X\nA,1,2,3,4\n', ['I1', 'O1', 'Z', ''], []],
    ['DMU,7,O1,7\nA,1,2,3\n', ['7', 'O1'], ['Columns B and D are both called 7. Column B is used.']],
  ])('which column a parameters file means by a repeated heading: %j', (csv, given, expected) => {
    const g = load(csv);
    for (const name of given) if (name) claimColumn(g, name);
    expect(describeRepeatedHeadings(g, given)).toEqual(expected);
  });

  test('a number typed in a circle is no name, so its columns wait', () => {
    const g = load('DMU,7,I1\nA,2,1\n');
    claimColumn(g, '7');
    const roles: Use[] = ['input', 'output'];
    const loaded = makeParameters({ INPUT_CATEGORIES: '7', OUTPUT_CATEGORIES: 'I1' });
    expect(typeHeadings(g, roles, loaded, [[0, 'I1'], [1, '7']])).toEqual(loaded);
    expect(marks(g, roles)).toEqual(['heading', 'heading']);
  });

  test('marks, the categorical choice and restrictions follow swapped headings', () => {
    const g = load('DMU,I1,I10,O1,G\nA,2,5,1,1\nB,4,2,1,2\n');
    const roles: Use[] = ['input', 'input', 'output', 'categorical'];
    const loaded = makeParameters({
      INPUT_CATEGORIES: 'I1; I10',
      OUTPUT_CATEGORIES: 'O1',
      NON_DISCRETIONARY_CATEGORIES: 'I1',
      WEAKLY_DISPOSAL_CATEGORIES: 'I10',
      CATEGORICAL_CATEGORY: 'G',
      ABS_WEIGHT_RESTRICTIONS: 'I1 <= 5; 0.1 <= O1',
      VIRTUAL_WEIGHT_RESTRICTIONS: 'I10 >= 0.1; I1 >= 0.2',
      PRICE_RATIO_RESTRICTIONS: 'I1/I10 >= 2; I10/O1 <= 3',
    });
    // I1 and I10 are swapped, and O1 and the categorical G
    const params = typeHeadings(g, roles, loaded, [[0, 'I10'], [2, 'G'], [1, 'I1'], [3, 'O1']]);
    expect(names(g)).toEqual(['I10', 'I1', 'G', 'O1']);
    expect(chosenColumnProblem(g, roles)).toBeNull();
    expect(params).toEqual({
      ...loaded,
      INPUT_CATEGORIES: 'I10; I1',
      OUTPUT_CATEGORIES: 'G',
      NON_DISCRETIONARY_CATEGORIES: 'I10',
      WEAKLY_DISPOSAL_CATEGORIES: 'I1',
      CATEGORICAL_CATEGORY: 'O1',
      ABS_WEIGHT_RESTRICTIONS: 'I10 <= 5; 0.1 <= G',
      VIRTUAL_WEIGHT_RESTRICTIONS: 'I1 >= 0.1; I10 >= 0.2',
      PRICE_RATIO_RESTRICTIONS: 'I10/I1 >= 2; I1/G <= 3',
    });
  });

  describe('a chosen column that takes a name leaves out the restrictions already on that name', () => {
    /** Types headings as the page does, with the restrictions also in the weights editor; returns the messages of each step that has any. */
    const typeAndTell = (g: Grid, roles: Use[], loaded: ReturnType<typeof makeParameters>, typed: [number, string][]) => {
      const kinds = ['ABS_WEIGHT_RESTRICTIONS', 'VIRTUAL_WEIGHT_RESTRICTIONS', 'PRICE_RATIO_RESTRICTIONS'] as const;
      let editor = { params: loaded, texts: Object.fromEntries(kinds.map((kind) => [kind, loaded[kind].split('; ').join('\n')])) as Record<(typeof kinds)[number], string>, lines: null };
      const told: string[][] = [];
      for (const [c, heading] of typed) {
        g.categories[c] = heading;
        const renames = claimNames(g, roles);
        const { messages, ...left } = leaveOutRestrictions(editor, namesTaken(g, roles, renames), g);
        if (messages.length) told.push(messages);
        const texts = { ...left.texts };
        for (const kind of kinds) texts[kind] = texts[kind].split('\n').map((line) => (line ? renameCategories(makeParameters({ [kind]: line }), renames)[kind] : line)).join('\n');
        editor = { params: renameCategories(left.params, renames), texts, lines: null };
      }
      for (const kind of kinds) expect(editor.texts[kind].split('\n').join('; ')).toBe(editor.params[kind]);
      return { params: editor.params, told };
    };
    const message = (restriction: string, column: string, name: string) => `The weight restriction <${restriction}> was left out, because column ${column} is now called ${name}. Write it again if it is meant for this column.`;
    const roles: Use[] = ['input', 'input', null, 'output'];
    const three = () => load('DMU,I1,I2,I3,O1\nA,5,10,3,1\nB,8,5,4,1\n');
    const chosen = { INPUT_CATEGORIES: 'I1; I2', OUTPUT_CATEGORIES: 'O1' };

    test.each([
      ['a swap', [[1, 'I3'], [2, 'I2']]],
      ['a swap, the other first', [[2, 'I2'], [1, 'I3']]],
      ['the other heading emptied first', [[2, ''], [1, 'I3'], [2, 'I2']]],
      ['the other heading replaced first', [[2, 'N'], [2, 'I2'], [1, 'I3']]],
    ] as [string, [number, string][]][])('%s', (_, typed) => {
      const loaded = makeParameters({ ...chosen, ABS_WEIGHT_RESTRICTIONS: 'I1 <= 7; I3 <= 0.01; I2 <= 5' });
      const g = three();
      const { params, told } = typeAndTell(g, roles, loaded, typed);
      expect(names(g)).toEqual(['I1', 'I3', 'I2', 'O1']);
      expect(told).toEqual([[message('I3 <= 0.01', 'C', 'I3')]]);
      expect(params).toEqual({ ...loaded, INPUT_CATEGORIES: 'I1; I3', ABS_WEIGHT_RESTRICTIONS: 'I1 <= 7; I3 <= 5' });
    });

    test('a circle with two columns that are not chosen', () => {
      for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
        const g = load('DMU,I1,I2,I3,O1\nA,5,10,3,1\n');
        const loaded = makeParameters({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', VIRTUAL_WEIGHT_RESTRICTIONS: '0.1 <= I1; 0.2 <= I2; 0.3 <= I3' });
        const { params, told } = typeAndTell(g, ['input', null, null, 'output'], loaded, order.map((c) => [c, ['I2', 'I3', 'I1'][c]!]));
        expect(names(g)).toEqual(['I2', 'I3', 'I1', 'O1']);
        expect(told).toEqual([[message('0.2 <= I2', 'B', 'I2')]]);
        // the restriction on I3 now names another column that is not chosen. That is accepted: it is not used until the user chooses a column of that name
        expect(params.VIRTUAL_WEIGHT_RESTRICTIONS).toBe('0.1 <= I2; 0.3 <= I3');
      }
    });

    test('a price ratio is left out as a whole, and several restrictions are listed in one message', () => {
      const loaded = makeParameters({ ...chosen, ABS_WEIGHT_RESTRICTIONS: 'I3 <= 0.01; I1 <= 7', PRICE_RATIO_RESTRICTIONS: 'I1/I3 >= 2; I1/I2 <= 4; I3 / I2 <= 9' });
      const { params, told } = typeAndTell(three(), roles, loaded, [[1, 'I3'], [2, 'I2']]);
      expect(told).toEqual([['The weight restrictions <I3 <= 0.01>, <I1/I3 >= 2>, <I3 / I2 <= 9> were left out, because column C is now called I3. Write them again if they are meant for this column.']]);
      expect(params).toEqual({ ...loaded, INPUT_CATEGORIES: 'I1; I3', ABS_WEIGHT_RESTRICTIONS: 'I1 <= 7', PRICE_RATIO_RESTRICTIONS: 'I1/I3 <= 4' });
    });

    test('a restriction on a name that no column had yet, then the heading corrected to it', () => {
      const g = load('DMU,Stafff,I2,O1\nA,5,10,1\n');
      const typo = { INPUT_CATEGORIES: 'Stafff; I2', OUTPUT_CATEGORIES: 'O1' };
      const { params, told } = typeAndTell(g, ['input', 'input', 'output'], makeParameters({ ...typo, ABS_WEIGHT_RESTRICTIONS: 'Staff <= 0.01; Stafff <= 7' }), [[0, 'Staff']]);
      expect(told).toEqual([[message('Staff <= 0.01', 'B', 'Staff')]]);
      expect(params).toEqual(makeParameters({ ...typo, INPUT_CATEGORIES: 'Staff; I2', ABS_WEIGHT_RESTRICTIONS: 'Staff <= 7' }));
    });

    test('columns that take names in one step have a sentence each', () => {
      // two columns wait for names that one change of cells frees, as removing a row can
      const g = load('DMU,A,B,C,D\nX,1,2,3,4\n');
      const uses: Use[] = ['input', 'input', null, null];
      g.categories[0] = 'C';
      g.categories[1] = 'D';
      claimNames(g, uses);
      for (const c of [2, 3]) setCell(g, 0, c, 'x');
      const renames = claimNames(g, uses, [2, 3]);
      const texts = { ABS_WEIGHT_RESTRICTIONS: 'C <= 1\nD <= 2\nD >= 0.1', VIRTUAL_WEIGHT_RESTRICTIONS: '', PRICE_RATIO_RESTRICTIONS: '' };
      expect(leaveOutRestrictions({ params: makeParameters({}), texts, lines: null }, namesTaken(g, uses, renames), g).messages).toEqual([
        message('C <= 1', 'B', 'C'),
        'The weight restrictions <D <= 2>, <D >= 0.1> were left out, because column C is now called D. Write them again if they are meant for this column.',
      ]);
    });

    test('nothing is left out between chosen columns, or while a heading only passes through the name of another', () => {
      const loaded = makeParameters({ ...chosen, ABS_WEIGHT_RESTRICTIONS: 'I1 <= 7; I3 <= 0.01; I2 <= 5' });
      expect(typeAndTell(three(), roles, loaded, [[0, 'I2'], [1, 'I1']])).toEqual({ told: [], params: { ...loaded, INPUT_CATEGORIES: 'I2; I1', ABS_WEIGHT_RESTRICTIONS: 'I2 <= 7; I3 <= 0.01; I1 <= 5' } });
      const passing: [number, string][] = ['', 'I', 'I3', 'I30'].map((h) => [1, h]);
      expect(typeAndTell(three(), roles, loaded, passing)).toEqual({ told: [], params: { ...loaded, INPUT_CATEGORIES: 'I1; I30', ABS_WEIGHT_RESTRICTIONS: 'I1 <= 7; I3 <= 0.01; I30 <= 5' } });
    });

    test('a column being chosen keeps the restrictions on the name it is chosen under, and other columns do not', () => {
      const g = load('DMU,A,B,C\nX,1,2,3\n');
      expect(namesTaken(g, ['input', null, null], [['Z', 'A']], 0)).toEqual([]);
      expect(namesTaken(g, ['input', null, 'input'], [['Z', 'A'], ['Y', 'C']], 0)).toEqual(['C']);
    });

    test('of a restriction between two number headings, only the one that a run restricts counts', () => {
      const g = load('DMU,1,2,O1\nA,5,10,1\nB,8,5,1\n');
      claimNames(g, []);
      const texts = { ABS_WEIGHT_RESTRICTIONS: '1 <= 2\n2 <= 1\n1 <= 0.5', VIRTUAL_WEIGHT_RESTRICTIONS: '2 >= 1', PRICE_RATIO_RESTRICTIONS: '1/2 <= 3\n2/O1 <= 1' };
      const left = leaveOutRestrictions({ params: makeParameters({}), texts, lines: null }, ['1'], g);
      expect(left.texts).toEqual({ ABS_WEIGHT_RESTRICTIONS: '2 <= 1', VIRTUAL_WEIGHT_RESTRICTIONS: '', PRICE_RATIO_RESTRICTIONS: '2/O1 <= 1' });
      expect(left.messages).toEqual([
        'The weight restrictions <1 <= 2>, <1 <= 0.5>, <2 >= 1>, <1/2 <= 3> were left out, because column B is now called 1. Write them again if they are meant for this column.',
      ]);
    });

    test('the errors shown in the weights editor stay with their lines', () => {
      const lines = { ABS_WEIGHT_RESTRICTIONS: [{ text: 'I3 <= 1' }, { text: 'bad', error: 'E' }], VIRTUAL_WEIGHT_RESTRICTIONS: [], PRICE_RATIO_RESTRICTIONS: [] };
      const texts = { ABS_WEIGHT_RESTRICTIONS: 'I3 <= 1\nbad', VIRTUAL_WEIGHT_RESTRICTIONS: '', PRICE_RATIO_RESTRICTIONS: '' };
      const left = leaveOutRestrictions({ params: makeParameters({}), texts, lines }, ['I3'], three());
      expect(left.texts.ABS_WEIGHT_RESTRICTIONS).toBe('bad');
      expect(left.lines!.ABS_WEIGHT_RESTRICTIONS).toEqual([{ text: 'bad', error: 'E' }]);
    });
  });

  test('of a line with several restrictions, only those on the taken name are left out', () => {
    const g = load('DMU,I1,I2,I3,O1\nA,2,5,1,9\n');
    claimNames(g, []);
    const texts = { ABS_WEIGHT_RESTRICTIONS: 'I1 <= 1; I3 <= 2\nI3 <= 3; I3 >= 1\nI2 <= 4;O1 <= 5', VIRTUAL_WEIGHT_RESTRICTIONS: '', PRICE_RATIO_RESTRICTIONS: '' };
    const lines = { ABS_WEIGHT_RESTRICTIONS: texts.ABS_WEIGHT_RESTRICTIONS.split('\n').map((text) => ({ text })), VIRTUAL_WEIGHT_RESTRICTIONS: [], PRICE_RATIO_RESTRICTIONS: [] };
    const params = makeParameters({ ABS_WEIGHT_RESTRICTIONS: 'I1 <= 1; I3 <= 2; I3 <= 3; I3 >= 1; I2 <= 4; O1 <= 5' });
    const left = leaveOutRestrictions({ params, texts, lines }, ['I3'], g);
    expect(left.texts.ABS_WEIGHT_RESTRICTIONS).toBe('I1 <= 1\nI2 <= 4;O1 <= 5');
    expect(left.lines!.ABS_WEIGHT_RESTRICTIONS).toHaveLength(2);
    expect(left.params.ABS_WEIGHT_RESTRICTIONS).toBe('I1 <= 1; I2 <= 4; O1 <= 5');
    expect(left.messages).toEqual([
      'The weight restrictions <I3 <= 2>, <I3 <= 3>, <I3 >= 1> were left out, because column D is now called I3. Write them again if they are meant for this column.',
    ]);
  });

  test('a line loses its mark when a restriction is left out of it, and other lines keep theirs', () => {
    const g = load('DMU,I1,I2,I3,O1\nA,2,5,1,9\n');
    claimNames(g, []);
    const texts = { ABS_WEIGHT_RESTRICTIONS: 'I1 <= 1; I3 <= 2\nI3 <= 3\nbad', VIRTUAL_WEIGHT_RESTRICTIONS: '', PRICE_RATIO_RESTRICTIONS: '' };
    const lines = {
      ABS_WEIGHT_RESTRICTIONS: texts.ABS_WEIGHT_RESTRICTIONS.split('\n').map((text) => ({ text, error: 'E' })),
      VIRTUAL_WEIGHT_RESTRICTIONS: [],
      PRICE_RATIO_RESTRICTIONS: [],
    };
    const left = leaveOutRestrictions({ params: makeParameters({}), texts, lines }, ['I3'], g);
    expect(left.texts.ABS_WEIGHT_RESTRICTIONS).toBe('I1 <= 1\nbad');
    expect(left.lines!.ABS_WEIGHT_RESTRICTIONS).toEqual([{ text: 'I1 <= 1' }, { text: 'bad', error: 'E' }]);
  });

  describe('weight restrictions stay in the editor', () => {
    const ABS = 'ABS_WEIGHT_RESTRICTIONS';
    const RATIO = 'PRICE_RATIO_RESTRICTIONS';
    const texts = (abs: string, ratio = '') => ({ ABS_WEIGHT_RESTRICTIONS: abs, VIRTUAL_WEIGHT_RESTRICTIONS: '', PRICE_RATIO_RESTRICTIONS: ratio });

    test('every stored restriction is shown, in order, also a repeated one', () => {
      expect(restrictionsText(' nonsense;;I1<=5 ;I1<=5;  Beds  >= 1; ')).toBe('nonsense\nI1<=5\nI1<=5\nBeds  >= 1');
    });

    test('only a text that the user changed is stored', () => {
      const params = makeParameters({ [ABS]: 'I1<=5 ;;bad', [RATIO]: 'I1/I2 >= 1' });
      const stored = texts('I1<=5\nbad', 'I1/I2 >= 1');
      expect(storeTypedLines(params, stored, stored)).toEqual(params);
      expect(storeTypedLines(params, texts('I1<=5\nbad', ' x \n\ny; z'), stored)).toEqual({ ...params, [RATIO]: 'x; y; z' });
      expect(storeTypedLines(params, texts(''), stored)).toEqual({ ...params, [ABS]: '', [RATIO]: '' });
    });

    test('a rename changes only the names in the text', () => {
      const names = ['I1', 'I2', 'O1'];
      expect(renameInText('  I2<=5\n\n0.1  >=  I1 ;I1 <= many;; I2 >= 0.1\nnot a I1 restriction\n\nI1 <= 9.50', ABS, [['I1', 'Staff']], names)).toBe(
        '  I2<=5\n\n0.1  >=  Staff ;Staff <= many;; I2 >= 0.1\nnot a I1 restriction\n\nStaff <= 9.50',
      );
      expect(renameInText('\n I1/I2 >= 2\n5 >= I2/I1', RATIO, [['I1', 'I2'], ['I2', 'I1']], names)).toBe('\n I2/I1 >= 2\n5 >= I1/I2');
      expect(renameInText('I1 <= 1', ABS, [['I1', '$&']], names)).toBe('$& <= 1');
    });

    test.each([
      ['I1 <= 0.1', ['I1', 'I2', 'O1'], true],
      // the column took a name that no column had before
      ['I1 <= 0.1', ['Old', '0.1', 'I2', 'O1'], true],
      ['Staf >= 0.1', ['Old', '0.1', 'I2', 'O1'], false],
    ])('a restriction is left out also if its bound is the name of a column: %s with %j', (line, before, isLeftOut) => {
      const g = load('DMU,Old,I1,0.1,O1\nA,2,5,1,1\n');
      claimNames(g, []);
      const left = leaveOutRestrictions({ params: makeParameters({ [ABS]: line }), texts: texts(line, line), lines: null }, ['I1'], g, before);
      expect(left.params[ABS]).toBe(isLeftOut ? '' : line);
      // not a price ratio, so it stays there
      expect(left.texts).toEqual(texts(isLeftOut ? '' : line, line));
      expect(left.messages).toHaveLength(isLeftOut ? 1 : 0);
    });

    test('the rest of the text stays when a restriction is left out', () => {
      const g = load('DMU,I1,I2,I3,O1\nA,2,5,1,9\n');
      claimNames(g, []);
      const left = leaveOutRestrictions({ params: makeParameters({}), texts: texts('I1<=5 ;; I3 <= 1;I2 <= 7\n\nI3 >= 0.1\n x'), lines: null }, ['I3'], g);
      expect(left.texts[ABS]).toBe('I1<=5 ;;I2 <= 7\n\n x');
    });

    test.each([
      ['a line above', 'I2 <= 1\nbad\nI1 <= 5\nworse', [undefined, 'E1', undefined, 'E3']],
      ['a line between', 'bad\n\nI1 <= 5\nworse', ['E1', undefined, undefined, 'E3']],
      ['a line corrected: its reason stays until it is checked', 'ba\nI1 <= 5\nworse', ['E1', undefined, 'E3']],
      ['a line written anew', 'I2 >= 1\nI1 <= 5\nworse', [undefined, undefined, 'E3']],
      ['a line emptied', '\nI1 <= 5\nworse', [undefined, undefined, 'E3']],
      ['the first deleted', 'I1 <= 5\nworse', [undefined, 'E3']],
      ['the last deleted', 'bad\nI1 <= 5', ['E1', undefined]],
      ['everything deleted', '', [undefined]],
      ['nothing changed', 'bad\nI1 <= 5\nworse', ['E1', undefined, 'E3']],
    ])('marks stay with their lines when the text is edited: %s', (_, text, errors) => {
      const lines = [{ text: 'bad', error: 'E1' }, { text: 'I1 <= 5' }, { text: 'worse', error: 'E3' }];
      const followed = followEdit(lines, text);
      expect(followed.map((line) => line.text)).toEqual(text.split('\n'));
      expect(followed.map((line) => line.error)).toEqual(errors);
    });

    test('a mark stays with its line when another is typed in front of it', () => {
      const typed = ['I2 <= 5bad', 'I2 <= 5\nbad'].reduce(followEdit, [{ text: 'bad', error: 'E1' }]);
      expect(typed.map((line) => line.error)).toEqual([undefined, 'E1']);
      const behind = ['bad\n', 'bad\nI', 'bad\nI1 <= 5'].reduce(followEdit, [{ text: 'bad', error: 'E1' }]);
      expect(behind.map((line) => line.error)).toEqual(['E1', undefined]);
    });

    test('namesBefore: the names of all columns before a rename', () => {
      const g = load('DMU,I1,X,O1\nA,2,abc,9\n');
      const roles: Use[] = ['input', null, 'output'];
      claimNames(g, roles);
      g.categories[0] = 'Staff';
      const renames = claimNames(g, roles);
      expect(renames).toEqual([['I1', 'Staff']]);
      expect(namesBefore(g, renames).sort()).toEqual(['I1', 'O1', 'X']);
    });
  });

  test('columnNames has the headings of columns that cannot be used, and the names that chosen columns keep', () => {
    const g = load('DMU,I1,X,O1\nA,2,abc,9\n');
    const roles: Use[] = ['input', null, 'output'];
    claimNames(g, roles);
    expect(categoryNames(g)).toEqual(['I1', 'O1']);
    expect(columnNames(g)).toEqual(['I1', 'O1', 'X']);
    g.categories[0] = '';
    claimNames(g, roles);
    expect(columnNames(g)).toEqual(['I1', 'O1', 'X']);
  });

  describe('a restriction that cannot be split into its categories stays as it is, and everything else is renamed', () => {
    const roles: Use[] = ['input', 'input', 'input', 'output'];
    const chosen = { INPUT_CATEGORIES: 'I1; I2; I3', OUTPUT_CATEGORIES: 'O1' };
    /** The lines that can be used, with the columns they apply to. */
    const applied = (g: Grid, params: ReturnType<typeof makeParameters>) =>
      (['ABS_WEIGHT_RESTRICTIONS', 'VIRTUAL_WEIGHT_RESTRICTIONS', 'PRICE_RATIO_RESTRICTIONS'] as const).map((kind) =>
        checkRestrictions(params[kind].split('; ').join('\n'), kind, columnNames(g), [...(chosenCategories(params) ?? [])])
          .lines.filter((line) => !line.error)
          .map((line) => line.text)
          .join('; '),
      );

    test.each([['a swap', [[1, 'I3'], [2, 'I2']], 'I3 <= 0.01', 'Cost/unit; I3; I2'], ['a rename', [[1, 'N2']], 'N2 <= 0.01', 'Cost/unit; N2; I3']] as const)(
      'a price ratio whose category got a slash, then %s',
      (_, typed, restriction, inputs) => {
        const g = load('DMU,I1,I2,I3,O1\nA,2,5,1,9\n');
        const loaded = makeParameters({ ...chosen, NON_DISCRETIONARY_CATEGORIES: 'I2', ABS_WEIGHT_RESTRICTIONS: 'I2 <= 0.01', PRICE_RATIO_RESTRICTIONS: 'I1/I3 >= 2; I2/O1 <= 7' });
        const slashed = typeHeadings(g, roles, loaded, [[0, 'Cost/unit']]);
        expect(slashed.PRICE_RATIO_RESTRICTIONS).toBe('Cost/unit/I3 >= 2; I2/O1 <= 7');
        const params = typeHeadings(g, roles, slashed, typed.map(([c, h]) => [c, h]));
        const name = restriction.split(' ')[0]!;
        expect(params).toEqual({
          ...loaded,
          INPUT_CATEGORIES: inputs,
          NON_DISCRETIONARY_CATEGORIES: name,
          ABS_WEIGHT_RESTRICTIONS: restriction,
          PRICE_RATIO_RESTRICTIONS: `Cost/unit/I3 >= 2; ${name}/O1 <= 7`,
        });
        expect(chosenColumnProblem(g, roles)).toBeNull();
        expect(applied(g, params)).toEqual([restriction, '', `${name}/O1 <= 7`]);
      },
    );

    test('a swap with a heading that has a slash, and back', () => {
      const g = load('DMU,I1,Cost/unit,I3,O1\nA,2,5,1,9\n');
      const loaded = makeParameters({ ...chosen, INPUT_CATEGORIES: 'I1; Cost/unit; I3', NON_DISCRETIONARY_CATEGORIES: 'I1', PRICE_RATIO_RESTRICTIONS: 'I1/I3 >= 2' });
      const swapped = typeHeadings(g, roles, loaded, [[0, 'Cost/unit'], [1, 'I1']]);
      expect(swapped).toEqual({ ...loaded, INPUT_CATEGORIES: 'Cost/unit; I1; I3', NON_DISCRETIONARY_CATEGORIES: 'Cost/unit', PRICE_RATIO_RESTRICTIONS: 'Cost/unit/I3 >= 2' });
      expect(applied(g, swapped)).toEqual(['', '', '']);
      const undone = typeHeadings(g, roles, swapped, [[0, 'I1'], [1, 'Cost/unit']]);
      expect(undone).toEqual({ ...loaded, PRICE_RATIO_RESTRICTIONS: 'Cost/unit/I3 >= 2' });
      expect(names(g)).toEqual(['I1', 'Cost/unit', 'I3', 'O1']);
      expect(applied(g, undone)).toEqual(['', '', '']);
    });

    test('a restriction with two bounds from a parameters file, then a swap', () => {
      const g = load('DMU,I1,I2,I3,O1\nA,2,5,1,9\n');
      const loaded = makeParameters({ ...chosen, ABS_WEIGHT_RESTRICTIONS: '0.1 <= I3 <= 5; I2 <= 0.01' });
      const params = typeHeadings(g, roles, loaded, [[0, 'I2'], [1, 'I1']]);
      expect(params).toEqual({ ...loaded, INPUT_CATEGORIES: 'I2; I1; I3', ABS_WEIGHT_RESTRICTIONS: '0.1 <= I3 <= 5; I1 <= 0.01' });
      expect(applied(g, params)).toEqual(['I1 <= 0.01', '', '']);
    });
  });

  test.each(['7', '2.5', '1e3', '007', '-3', 'nan'])('a column of a loaded file whose heading is the number %s can be chosen, as in pyDEA', (heading) => {
    const g = load(`DMU,I1,${heading},O\nA,5,10,1\n`);
    expect(names(g)).toEqual(['I1', heading, 'O']);
    expect(columnProblem(g, 1)).toBeNull();
    claimNames(g, ['input', 'input', 'output']);
    expect(chosenColumnProblem(g, ['input', 'input', 'output'])).toBeNull();
    expect(gridToInput(g).data.categories).toEqual(['I1', heading, 'O']);
  });

  test('a typed heading that is a number is no name, also after a value is edited', () => {
    const g = load('DMU,I1,X,O\nA,5,10,1\n');
    const none: Use[] = [null, null, null];
    g.categories[1] = '7';
    claimNames(g, none);
    expect(columnProblem(g, 1)).toBe('A category name cannot be a number');
    setCell(g, 0, 1, '4');
    claimNames(g, none, [1]);
    expect(columnProblem(g, 1)).toBe('A category name cannot be a number');
    expect(names(g)).toEqual(['I1', '', 'O']);
    // nor one typed in a table that is not loaded
    const typed = emptyGrid(1, 1);
    typed.categories[0] = '7';
    setCell(typed, 0, 0, '4');
    claimNames(typed, [null]);
    expect(columnProblem(typed, 0)).toBe('A category name cannot be a number');
  });

  test('a loaded number heading that is deleted and typed again is still a name, and one with ; is none', () => {
    const g = load('DMU,I1,7,O\nA,5,10,1\n');
    for (const heading of ['', '7', '70', '7']) {
      g.categories[1] = heading;
      claimNames(g, [null, null, null]);
      expect(columnProblem(g, 1) === null).toBe(heading === '7');
    }
    expect(columnProblem(load('DMU,I1,a;b,O\nA,5,10,1\n'), 1)).toBe('A category name cannot contain ";"');
  });

  test('of two columns with one loaded number heading the first that can be used has the name', () => {
    const g = load('DMU,7,7,O\nA,1,2,3\n');
    expect(names(g)).toEqual(['7', '', 'O']);
    expect(names(load('DMU,7,7,O\nA,x,2,3\n'))).toEqual(['', '7', 'O']);
    expect(columnProblem(g, 1)).not.toBeNull();
  });

  test('a loaded heading that is a number stays a name while its column can be used', () => {
    const g = load('DMU,I1,7,O\nA,5,10,1\n');
    expect(columnProblem(g, 1)).toBeNull();
    expect(claimColumn(g, '7')).toBe(1);
    const roles: Use[] = [null, 'input', null];
    claimNames(g, roles);
    expect(columnProblem(g, 1)).toBeNull();
    // unticked, it can be ticked again, also after a value that can't be used is corrected
    claimNames(g, [null, null, null]);
    expect(names(g)).toEqual(['I1', '7', 'O']);
    setCell(g, 0, 1, 'x');
    claimNames(g, [null, null, null], [1]);
    expect(columnProblem(g, 1)).toBe('The column has 1 value that is negative or not a number');
    setCell(g, 0, 1, '10');
    claimNames(g, [null, null, null], [1]);
    expect(names(g)).toEqual(['I1', '7', 'O']);
    expect(columnProblem(g, 1)).toBeNull();
  });

  test('a claimed number heading that is renamed cannot be typed back, as in pyDEA', () => {
    const g = load('DMU,I1,7,O\nA,5,10,1\n');
    claimColumn(g, '7');
    const roles: Use[] = [null, 'input', null];
    claimNames(g, roles);
    g.categories[1] = 'X';
    expect(claimNames(g, roles)).toEqual([['7', 'X']]);
    g.categories[1] = '7';
    expect(claimNames(g, roles)).toEqual([]);
    expect(chosenColumnProblem(g, roles)).toBe('Column C is chosen, but its heading <7> can\'t be used.');
  });

  test('of two columns with one number heading a parameters file claims the one whose values can be used', () => {
    const claimed = (csv: string) => claimColumn(load(csv), '7');
    expect(claimed('DMU,7,7,O\nD0,5,9,1\nD1,-1,5,1\n')).toBe(1);
    expect(claimed('DMU,7,7,O\nD0,5,9,1\nD1,1,5,1\n')).toBe(0);
    // neither can be used: the first, to be marked
    expect(claimed('DMU,7,7,O\nD0,x,9,1\nD1,1,-5,1\n')).toBe(0);
  });

  test('a parameters file claims a column that can\'t be used, and names the ones the data does not have', () => {
    const g = load('DMU,I,H,H,O\nX,abc,1,2,3\n');
    expect(claimColumn(g, 'I')).toBe(0);
    expect(claimColumn(g, 'H')).toBe(1);
    expect(claimColumn(g, 'Z')).toBeNull();
    const loaded = makeParameters({ INPUT_CATEGORIES: 'I;Z;Y', OUTPUT_CATEGORIES: 'O;B' });
    expect(missingFromData(loaded, headerNames(g))).toEqual(['Y', 'Z', 'B']);
  });

  test('the core stops on a bad value in a used category, before anything else', async () => {
    const highs = await createHighs();
    const data = { dmus: ['A', 'B'], categories: ['I', 'O'], values: [[-1, 1], [null, 1]] };
    const params = { ...defaultParameters(), INPUT_CATEGORIES: 'I', OUTPUT_CATEGORIES: 'O' };
    expect(() => runDea(highs, data, params)).toThrow('DMU <A> has the value -1.0 for category <I>. Values must not be negative. Correct it, or stop using I.');
  });
});
