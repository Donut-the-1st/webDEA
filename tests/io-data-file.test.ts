/**
 * Saving the edited data table (pyDEA's save_data_to_file), category name
 * validation and renaming (pyDEA's validate_category_name and
 * Parameters.change_category_name).
 */
import { describe, expect, test } from 'vitest';
import { categoryNameProblem, DeaError, makeParameters, renameCategories, renameCategory } from '../src/core/index.ts';
import { dataFileBytes, dataToCsv, readDataFile, xlsxSheetNames } from '../src/io/index.ts';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import readXlsxFile from 'read-excel-file/universal-single-thread';

const table = {
  header: ['DMU ', ' I1', 'O1'],
  rows: [
    ['A', '1.5', 2],
    ['B, Ltd', '0.1', '1e3'],
    ['=C', 0.30000000000000004, '7'],
  ],
};

describe('saving the data table', () => {
  test('csv reads back with the same names and numbers', async () => {
    const text = dataToCsv(table);
    expect(text).toBe('DMU,I1,O1\nA,1.5,2\n"B, Ltd",0.1,1000\n=C,0.30000000000000004,7\n');
    const back = await readDataFile('d.csv', new TextEncoder().encode(text));
    expect(back.dmuColumnName).toBe('DMU');
    expect(back.categories).toEqual(['I1', 'O1']);
    expect(back.rows.map((r) => [r.dmu, ...r.values])).toEqual([
      ['A', 1.5, 2],
      ['B, Ltd', 0.1, 1000],
      ['=C', 0.30000000000000004, 7],
    ]);
  });

  test('csv starts with the UTF-8 marker, which is not read back as part of the first heading', async () => {
    const bytes = await dataFileBytes('d.csv', { header: ['DMU', 'Tāone'], rows: [['Māori', '1']] });
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const back = await readDataFile('d.csv', bytes);
    expect(back.dmuColumnName).toBe('DMU');
    expect(back.categories).toEqual(['Tāone']);
    expect(back.rows.map((r) => [r.dmu, ...r.values])).toEqual([['Māori', 1]]);
  });

  test.each(['d.csv', 'd.xlsx'])('%s: DMU names that look like numbers stay as they are', async (file) => {
    // pyDEA's xlsx writes 1, 2 and 1 (fork issue 18); a name that was a number in the file stays one
    const names = ['001', '002', '1', 'nan', '1e3', 7];
    const bytes = await dataFileBytes(file, { header: ['DMU', 'I1'], rows: names.map((name, i) => [name, String(i + 1)]) });
    const back = await readDataFile(file, bytes);
    expect(back.rows.map((r) => [r.dmu, ...r.values])).toEqual(names.map((name, i) => [file === 'd.csv' ? String(name) : name, i + 1]));
  });

  test('xlsx: the data on the sheet asked for, numbers as numbers', async () => {
    const bytes = await dataFileBytes('d.xlsx', table, 'Data');
    expect(await xlsxSheetNames(bytes)).toEqual(['Data']);
    const back = await readDataFile('d.xlsx', bytes, 'Data');
    expect(back.categories).toEqual(['I1', 'O1']);
    expect(back.rows.map((r) => [r.dmu, ...r.values])).toEqual([
      ['A', 1.5, 2],
      ['B, Ltd', 0.1, 1000],
      // 16 significant digits, as openpyxl writes numbers (pyDEA's xlsx has 0.3 too)
      ['=C', 0.3, 7],
    ]);
  });

  test('xlsx: the loaded workbook keeps its other sheets, and the data replaces its sheet', async () => {
    const existing = new Uint8Array(
      await writeXlsxFile([
        { sheet: 'Notes', data: [[{ value: 'keep me', type: String }], [{ value: 42, type: Number }]] },
        { sheet: 'Data', data: [[{ value: 'old', type: String }]] },
      ]).toArrayBuffer(),
    );
    const bytes = await dataFileBytes('d.xlsx', table, 'Data', existing);
    const sheets = await readXlsxFile(bytes);
    expect(sheets.map((s) => s.sheet)).toEqual(['Notes', 'Data']);
    expect(sheets[0]!.data).toEqual([['keep me'], [42]]);
    expect(sheets[1]!.data[0]).toEqual(['DMU', 'I1', 'O1']);
    const added = await readXlsxFile(await dataFileBytes('d.xlsx', table, 'New', existing));
    expect(added.map((s) => s.sheet)).toEqual(['Notes', 'Data', 'New']);
  });

  test('other extensions and an empty sheet name are refused', async () => {
    await expect(dataFileBytes('d.txt', table)).rejects.toThrow(new DeaError('File d.txt has unsupported output format'));
    await expect(dataFileBytes('d.xlsx', table, '')).rejects.toThrow(new DeaError('Sheet name is not specified'));
  });

  test('a name with no extension keeps the format of the file it replaces, else xlsx (pyDEA b3d7870)', async () => {
    const csv = new TextEncoder().encode(dataToCsv(table));
    expect(new TextDecoder().decode(await dataFileBytes('d', table, 'Data', csv))).toBe(dataToCsv(table));
    expect(await xlsxSheetNames(await dataFileBytes('d', table, 'Data'))).toEqual(['Data']);
  });
});

describe('category names', () => {
  test.each([
    ['I1n', 0, ['I1n', 'I2', 'O2'], null],
    ['I1n;', 0, ['I1n;', 'I2', 'O2'], 'A category name cannot contain ";"'],
    ['1.2', 0, ['1.2', 'I2', 'O2'], 'A category name cannot be a number'],
    [' nan ', 0, [' nan '], 'A category name cannot be a number'],
    ['I1n', 0, ['I1n', 'I1n', 'O2'], 'Another category has this name'],
    ['', 0, [''], 'A category needs a name'],
  ] as const)('%j at %i in %j', (name, index, categories, problem) => {
    expect(categoryNameProblem(name, index, categories)).toBe(problem);
  });

  test('renaming changes every parameter that names the category', () => {
    const params = makeParameters({
      INPUT_CATEGORIES: 'I1;I2',
      OUTPUT_CATEGORIES: 'O1',
      NON_DISCRETIONARY_CATEGORIES: 'I1',
      WEAKLY_DISPOSAL_CATEGORIES: 'I2; I1',
      ABS_WEIGHT_RESTRICTIONS: 'I1 <= 7; 0.5 >=  I1 ; I2 >= 1',
      VIRTUAL_WEIGHT_RESTRICTIONS: '0.1 <= I1',
      PRICE_RATIO_RESTRICTIONS: 'I1 / O1 <= 5; O1/I1 >= 0.2; I2/O1 <= 3',
      CATEGORICAL_CATEGORY: 'I1',
      DATA_FILE: 'I1.xlsx',
    });
    const renamed = renameCategory(params, 'I1', 'Labour');
    expect(renamed).toEqual({
      ...params,
      INPUT_CATEGORIES: 'Labour; I2',
      NON_DISCRETIONARY_CATEGORIES: 'Labour',
      WEAKLY_DISPOSAL_CATEGORIES: 'I2; Labour',
      ABS_WEIGHT_RESTRICTIONS: 'Labour <= 7; 0.5 >=  Labour; I2 >= 1',
      VIRTUAL_WEIGHT_RESTRICTIONS: '0.1 <= Labour',
      PRICE_RATIO_RESTRICTIONS: 'Labour/O1 <= 5; O1/Labour >= 0.2; I2/O1 <= 3',
      CATEGORICAL_CATEGORY: 'Labour',
    });
    expect(renameCategory(params, 'X', 'Y')).toEqual(params);
  });

  test('categories renamed at once can swap names, and names that contain each other are told apart', () => {
    const params = makeParameters({
      INPUT_CATEGORIES: 'I1; I10; I100',
      OUTPUT_CATEGORIES: 'O1',
      ABS_WEIGHT_RESTRICTIONS: 'I1 <= 7; I10 <= 8; 0.5 <= I100',
      PRICE_RATIO_RESTRICTIONS: 'I1/O1 >= 2; I10 / I1 <= 5; I100/I10 >= 1',
    });
    expect(renameCategories(params, [['I1', 'O1'], ['O1', 'I1']])).toEqual({
      ...params,
      INPUT_CATEGORIES: 'O1; I10; I100',
      OUTPUT_CATEGORIES: 'I1',
      ABS_WEIGHT_RESTRICTIONS: 'O1 <= 7; I10 <= 8; 0.5 <= I100',
      PRICE_RATIO_RESTRICTIONS: 'O1/I1 >= 2; I10/O1 <= 5; I100/I10 >= 1',
    });
    expect(renameCategories(params, [['I1', 'I10'], ['I10', 'I1']])).toEqual({
      ...params,
      INPUT_CATEGORIES: 'I10; I1; I100',
      ABS_WEIGHT_RESTRICTIONS: 'I10 <= 7; I1 <= 8; 0.5 <= I100',
      PRICE_RATIO_RESTRICTIONS: 'I10/O1 >= 2; I1/I10 <= 5; I100/I1 >= 1',
    });
  });

  test.each([
    // the category is the side that createBounds takes: on the left of <=, on the right of >=
    ['1 <= 2', [['2', 'Beds']], '1 <= 2'],
    ['1 <= 2', [['1', 'Staff']], 'Staff <= 2'],
    ['1 <= 2', [['1', '2'], ['2', '1']], '2 <= 2'],
    ['2 >= 1', [['2', 'Beds']], '2 >= 1'],
    [' 2 >=  1 ', [['1', 'Staff']], '2 >=  Staff'],
    // only one side is a category
    ['1 <= 0.01', [['1', 'Staff']], 'Staff <= 0.01'],
    ['1 >= 0.01', [['1', 'Staff']], 'Staff >= 0.01'],
    ['0.01 <= 1', [['1', 'Staff']], '0.01 <= Staff'],
    // the other side is no number: not a restriction on 1
    ['I1 >= 1', [['I1', 'Labour']], 'Labour >= 1'],
  ] as const)('a restriction on a category called by a number, %j with %j', (restriction, renames, expected) => {
    for (const kind of ['ABS_WEIGHT_RESTRICTIONS', 'VIRTUAL_WEIGHT_RESTRICTIONS'] as const) {
      expect(renameCategories(makeParameters({ [kind]: restriction }), renames, ['1', '2', 'I1'])[kind].trim()).toBe(expected);
    }
  });

  test('a price ratio of categories called by numbers', () => {
    const params = makeParameters({ PRICE_RATIO_RESTRICTIONS: '1/2 <= 1; 2 >= 1/2' });
    expect(renameCategories(params, [['1', 'Staff']], ['1', '2']).PRICE_RATIO_RESTRICTIONS).toBe('Staff/2 <= 1; 2 >= Staff/2');
    expect(renameCategories(params, [['2', 'Beds']], ['1', '2']).PRICE_RATIO_RESTRICTIONS).toBe('1/Beds <= 1; 2 >= 1/Beds');
  });

  test('a category called I1/I2 is not the price ratio of I1 and I2', () => {
    const params = makeParameters({ INPUT_CATEGORIES: 'I1; I2; I1/I2', PRICE_RATIO_RESTRICTIONS: 'I1/I2 >= 3' });
    expect(renameCategories(params, [['I1/I2', 'O1/I2']])).toEqual({ ...params, INPUT_CATEGORIES: 'I1; I2; O1/I2' });
  });
});
