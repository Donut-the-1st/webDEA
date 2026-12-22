/**
 * Python's number formatting in output files, pyDEA's csv text writer, and
 * output file names. Expected values marked "Python" were printed by Python
 * 3.12.
 */
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { DeaError, makeParameters } from '../src/core/index.ts';
import { formatFixed, roundSignificant } from '../src/core/pyformat.ts';
import { formatCalculationTime, formatCsvValue, formatData, pyDeaCsvField, formatRunDate, outputFileName, safeCsvText, sheetsToCsvZip, sheetsToXlsx, sheetToCsv } from '../src/io/index.ts';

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

  test('pyDEA format_data: every number Python\'s float() reads gets 6 decimals', () => {
    expect(formatData(3)).toBe('3.000000');
    expect(formatData('1')).toBe('1.000000');
    expect(formatData('0.05')).toBe('0.050000');
    expect(formatData(' 1_0 ')).toBe('10.000000');
    expect(formatData('NaN')).toBe('nan');
    expect(formatData('Infinity')).toBe('inf');
    expect(formatData('input orientation, CRS')).toBe('input orientation, CRS');
    expect(formatData('')).toBe('');
    // Python: '%.6f' % float('１２') is '12.000000'
    expect(formatData('１２')).toBe('12.000000');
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
    ['-1', '-1.000000'],
    [' -1e3 ', '-1000.000000'],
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
    expect(sheetToCsv({ name: 'S', writes: [...sheet.writes] })).toBe('\n"input orientation, CRS"\n\'=cmd,-0.250000\nDMU 1,1.000000');
    expect(sheetToCsv({ name: 'S', writes: [...sheet.writes] }, 'safe')).toBe('\n"input orientation, CRS"\n\'=cmd,-0.250000\nDMU 1,1.000000');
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
