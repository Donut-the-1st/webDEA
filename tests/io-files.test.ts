/**
 * Python's number formatting in output files, pyDEA's csv text writer, and
 * output file names. Expected values marked "Python" were printed by Python
 * 3.12.
 */
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { DeaError, makeParameters } from '../src/core/index.ts';
import { formatFixed, roundSignificant } from '../src/core/pyformat.ts';
import { formatCalculationTime, formatCell, formatCsvValue, pyDeaCsvField, formatRunDate, outputFileName, safeCsvText, sheetsToCsvZip, sheetsToXlsx, sheetToCsv } from '../src/io/index.ts';
import type { OutputSheet } from '../src/io/index.ts';

describe('Python number formatting', () => {
  test.each([
    // Python: '%.6f' % x
    [1.222222222222222, '1.222222'],
    [0.123456789, '0.123457'],
    [1 / 128, '0.007812'],
    [3 / 128, '0.023438'],
    [-0.0, '-0.000000'],
    [-1e-9, '-0.000000'],
    [-2.5e-6, '-0.000003'],
    [1e22, '10000000000000000000000.000000'],
    [5e-324, '0.000000'],
    [Infinity, 'inf'],
    [-Infinity, '-inf'],
    [Number.NaN, 'nan'],
  ])('%.6f of %s', (x, text) => {
    expect(formatFixed(x)).toBe(text);
  });

  test.each([
    // Python: float('%.16g' % x), as openpyxl writes numbers
    [0.37708383233738274, 0.3770838323373827],
    [13109 / 131072, 0.1000137329101562],
    [1.6521739130434778, 1.652173913043478],
    [123456789012345678, 1.234567890123457e17],
    [0.1, 0.1],
    [2 ** 53 + 2, 9007199254740994],
    [5e-324, 5e-324],
    [-1 / 3, -0.3333333333333333],
  ])('%.16g of %s', (x, value) => {
    expect(roundSignificant(x)).toBe(value);
  });

  test('pyDEA format_data: numbers get 6 decimals, text is kept', () => {
    expect(formatCell(3)).toBe('3.000000');
    for (const text of ['1', '0.05', ' 1_0 ', 'NaN', 'Infinity', 'input orientation, CRS', '', '１２']) {
      expect(formatCell(text)).toBe(text);
    }
  });

  test('text is written as typed, also when it reads as a number', () => {
    for (const name of ['001', '1', '1e3', 'nan']) expect(formatCell(name)).toBe(name);
    expect(formatCell(2019, 'name')).toBe('2019');
    expect(formatCell(2.5, 'name')).toBe('2.5');
    expect(formatCell(2019)).toBe('2019.000000');
  });

  test('a number name has no decimals in either csv style, and is not a formula', () => {
    const sheet: OutputSheet = { name: 'S', writes: [[0, 0, -2019, 'name'], [0, 1, 0.5], [1, 0, '001', 'name']] };
    for (const style of ['pydea', 'safe'] as const) expect(sheetToCsv(sheet, style)).toBe('\n-2019,0.500000\n001');
  });

  test('text that reads as a number stays in one cell when it holds a line break', () => {
    for (const safe of [false, true]) expect(formatCsvValue('1\n', safe)).toBe('"1\n"');
  });

  test('run date and calculation time', () => {
    expect(formatRunDate(new Date(2026, 11, 9, 1, 2, 3))).toBe('Wed Dec  9 01:02:03 2026');
    expect(formatCalculationTime(0.0448961234)).toBe('0.044896 seconds');
    expect(formatCalculationTime(2)).toBe('2.0 seconds');
    expect(formatCalculationTime(0.00001)).toBe('1e-05 seconds');
  });
});

describe('csv files', () => {
  test("pyDEA's text writer: a leading newline, no padding of skipped columns, one delimiter before a row that starts later", () => {
    const sheet = {
      name: 'S',
      writes: [
        [0, 0, 'a'],
        [0, 2, 'b'],
        [1, 1, 'c'],
        [1, 2, 1.5],
        [3, 0, 'd'],
      ] as const,
    };
    expect(sheetToCsv({ name: 'S', writes: [...sheet.writes] })).toBe('\na,b\n,c,1.500000\nd');
  });

  test('a zip file with a folder of csv files', () => {
    const zip = unzipSync(sheetsToCsvZip([{ name: 'A', writes: [[0, 0, 'x']] }, { name: 'B', writes: [] }], 'data_result'));
    expect(Object.keys(zip)).toEqual(['data_result/A.csv', 'data_result/B.csv']);
    expect(strFromU8(zip['data_result/A.csv']!)).toBe('\nx');
  });

  test.each(['pydea', 'safe'] as const)('%s style: every csv file starts with the UTF-8 marker', (style) => {
    const zip = unzipSync(sheetsToCsvZip([{ name: 'A', writes: [[0, 0, 'Māori']] }, { name: 'B', writes: [] }], 'r', style));
    for (const bytes of Object.values(zip)) expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    // one marker, then the sheet's text as UTF-8
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    expect(decoder.decode(zip['r/A.csv']!)).toBe('\uFEFF\nMāori');
    expect(decoder.decode(zip['r/B.csv']!)).toBe('\uFEFF');
  });

  test('the folder is one path part, so unzipping stays in the chosen folder', () => {
    for (const folder of ['', '.', '..', 'a/b', 'a\\b']) {
      expect(() => sheetsToCsvZip([{ name: 'A', writes: [] }], folder)).toThrow();
    }
  });
});

describe('safe csv', () => {
  test.each([
    ['=1+1', "'=1+1"],
    ['+A1', "'+A1"],
    ['-2+3', "'-2+3"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['\t=1', "'\t=1"],
    ['\r=1', '"\'\r=1"'],
    ['  =1', "'  =1"],
    ['\uFF1D1+1', "'\uFF1D1+1"],
    ['=HYPERLINK("http://x","y")', '"\'=HYPERLINK(""http://x"",""y"")"'],
    ['input orientation, CRS', '"input orientation, CRS"'],
    ['say "hi"', '"say ""hi"""'],
    ['a\nb', '"a\nb"'],
    ['Hospital A', 'Hospital A'],
    ['-', '-'],
    ['=', '='],
    ['', ''],
  ])('text %j is written as %j', (text, safe) => {
    expect(safeCsvText(text)).toBe(safe);
  });

  // the cases of pyDEA's tests/test_solution_text_writer.py, and where the safe style differs
  test.each([
    ['=1+1', "'=1+1"],
    ['+A1', "'+A1"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['-', '-'],
    ['=', '='],
    ['\t=1', "'\t=1"],
    ['\r=1', '"\'\r=1"'],
    ['  =1', '  =1'],
    ['\uFF1D1+1', '\uFF1D1+1'],
    ['=HYPERLINK("http://x","y")', '"\'=HYPERLINK(""http://x"",""y"")"'],
    ['input orientation, CRS', '"input orientation, CRS"'],
    ['say "hi"', '"say ""hi"""'],
    ['a\nb', '"a\nb"'],
    ['Hospital A', 'Hospital A'],
    ['-1', '-1'],
    [' -1e3 ', ' -1e3 '],
    ['', ''],
  ])('pyDEA writes text %j as %j', (text, field) => {
    expect(pyDeaCsvField(text)).toBe(field);
    expect(formatCsvValue(text)).toBe(field);
  });

  test('numbers, and text Python reads as a number, are written as in pyDEA', () => {
    for (const value of [-1.5, 0, Infinity, -Infinity, Number.NaN, '-1', '+2', '-inf', ' 1_0 ']) {
      expect(formatCsvValue(value, true)).toBe(formatCsvValue(value));
    }
  });

  test('both styles change only text cells', () => {
    const sheet = {
      name: 'S',
      writes: [[0, 0, 'input orientation, CRS'], [1, 0, '=cmd'], [1, 1, -0.25], [2, 0, 'DMU 1'], [2, 1, '1']] as const,
    };
    expect(sheetToCsv({ name: 'S', writes: [...sheet.writes] })).toBe('\n"input orientation, CRS"\n\'=cmd,-0.250000\nDMU 1,1');
    expect(sheetToCsv({ name: 'S', writes: [...sheet.writes] }, 'safe')).toBe('\n"input orientation, CRS"\n\'=cmd,-0.250000\nDMU 1,1');
    const zip = unzipSync(sheetsToCsvZip([{ name: 'S', writes: [...sheet.writes] }], 'r', 'safe'));
    expect(strFromU8(zip['r/S.csv']!)).toBe(sheetToCsv({ name: 'S', writes: [...sheet.writes] }, 'safe'));
  });
});

test('an xlsx sheet with more rows than a function call can take arguments', async () => {
  const writes: [number, number, number][] = [];
  for (let r = 0; r < 250_000; r++) writes.push([r, 0, r]);
  const bytes = await sheetsToXlsx([{ name: 'S', writes }]);
  expect(bytes.length).toBeGreaterThan(0);
}, 60_000);

describe('output file name', () => {
  test.each([
    [{ DATA_FILE: 'C:\\data\\Book1.xlsx' }, 'xlsx', { format: 'xlsx', fileName: 'Book1_result.xlsx' }],
    [{ DATA_FILE: 'data.csv', OUTPUT_FILE: 'AUTO' }, 'csv', { format: 'csv', fileName: 'data_result.zip', folder: 'data_result' }],
    [{ DATA_FILE: 'a.b.csv', OUTPUT_FILE: '  ' }, 'xlsx', { format: 'xlsx', fileName: 'a.b_result.xlsx' }],
    // pasted or typed data has no file
    [{ DATA_FILE: '' }, 'xlsx', { format: 'xlsx', fileName: 'data_result.xlsx' }],
    [{ DATA_FILE: '', OUTPUT_FILE: 'auto' }, 'csv', { format: 'csv', fileName: 'data_result.zip', folder: 'data_result' }],
    [{ DATA_FILE: 'data.csv', OUTPUT_FILE: '/tmp/out/res.csv' }, 'xlsx', { format: 'csv', fileName: 'res.zip', folder: 'res' }],
    [{ DATA_FILE: 'data.csv', OUTPUT_FILE: 'res.xlsx' }, 'csv', { format: 'xlsx', fileName: 'res.xlsx' }],
    // os.path.splitext finds no extension in a name of leading dots, so pyDEA
    // b3d7870 writes it in the format asked for (detect_file_format)
    [{ DATA_FILE: 'data.csv', OUTPUT_FILE: '.csv' }, 'xlsx', { format: 'xlsx', fileName: '.csv.xlsx' }],
    [{ DATA_FILE: 'data.csv', OUTPUT_FILE: '...csv' }, 'csv', { format: 'csv', fileName: '...csv.zip', folder: '...csv' }],
    // a name with no extension: the format asked for, and the browser gets an extension
    [{ DATA_FILE: 'data.csv', OUTPUT_FILE: 'results' }, 'xlsx', { format: 'xlsx', fileName: 'results.xlsx' }],
    [{ DATA_FILE: 'data.csv', OUTPUT_FILE: 'results' }, 'csv', { format: 'csv', fileName: 'results.zip', folder: 'results' }],
    [{ DATA_FILE: 'data.csv', OUTPUT_FILE: 'RES.XLSX' }, 'csv', { format: 'xlsx', fileName: 'RES.XLSX' }],
    [{ DATA_FILE: 'data.csv', OUTPUT_FILE: 'a..csv' }, 'xlsx', { format: 'csv', fileName: 'a..zip', folder: 'a.' }],
  ] as const)('%j as %s', (params, format, name) => {
    expect(outputFileName(makeParameters(params), format)).toEqual(name);
  });

  test('an output file that is neither xlsx nor csv', () => {
    expect(() => outputFileName(makeParameters({ OUTPUT_FILE: 'res.txt' }), 'xlsx')).toThrow(new DeaError('File res.txt has unsupported output format'));
  });
});
