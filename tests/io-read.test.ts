/**
 * Reading data files as pyDEA's read_data and convert_to_dictionary do
 * (pyDEA/core/data_processing/read_data.py). The expected values of csv
 * parsing come from Python 3.12's csv module; the data of every reference
 * case from pyDEA itself (reference.json).
 */
import fs from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import type { Row } from 'write-excel-file/universal-single-thread';
import { beforeAll, describe, expect, test } from 'vitest';
import { DeaError, makeParameters, prepareData, runDea } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import { dataToCsv, decimalMark, decodeText, describeBlankHeadings, describeLeftOutRows, describeNameProblems, describeTitle, detectFileFormat, fileExtension, readCsvData, readDataFile, readPythonCsv, nameText, readXlsxData, solutionSheets, tableToData, xlsxSheetNames } from '../src/io/index.ts';
import { isErrorCase, loadReference, num, referenceCases } from './reference.ts';
import { caseDataPath } from './io-reference.ts';
import { cellKind, gridFromTable, gridToSave } from '../src/ui/grid.ts';

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
});

async function readCase(name: string) {
  const file = caseDataPath(name);
  return readDataFile(file, fs.readFileSync(file));
}

describe.each(referenceCases().filter((c) => !isErrorCase(c)))('%s', (name) => {
  test('reads the data pyDEA read, with the same types of names', async () => {
    const reference = loadReference(name);
    const input = tableToData(await readCase(name));
    // missing values are left out or replaced by the run (reference-models.test.ts compares that data)
    const { data, keptDmus } = prepareData(input.data, reference.parameters);
    const dmuNames = keptDmus.map((d) => input.dmuNames[d]);
    const want = reference.data!;
    expect(dmuNames).toEqual(want.dmus);
    expect(data.dmus).toEqual(want.dmus.map(String));
    expect(data.categories).toEqual(want.categories.map(String));
    expect(data.values).toEqual(want.values.map((row) => row.map(num)));
  });
});

test('a header cell above the DMU names names the DMU column', async () => {
  expect((await readCase('env_csv_header_example2')).dmuColumnName).toBe('TestName');
  expect((await readCase('env_rts_page181')).dmuColumnName).toBeNull();
});

test('an xlsx number cell keeps its type as a DMU name', async () => {
  // LBNL is csv: its numeric names are text, as in pyDEA
  const lbnl = tableToData(await readCase('env_rts_lbnl'));
  expect(typeof lbnl.dmuNames[0]).toBe('string');
  const bytes = await writeXlsxFile([
    ['', 'I', 'O'],
    [1, 2, 3],
    [2.5, 1, 4],
    ['B', 3, 5],
  ]).toArrayBuffer();
  expect(tableToData(await readXlsxData(bytes)).dmuNames).toEqual([1, 2.5, 'B']);
});

describe('reading errors', () => {
  test('a text cell: pyDEA\'s message, with the row', async () => {
    expect(loadReference('error_text_cell').errors).toEqual(['DMU <B> has <abc> for category <I1>, which is not a number. Correct it, or stop using I1.']);
    const table = await readCase('error_text_cell');
    expect(() => tableToData(table)).toThrow(new DeaError('DMU <B> (row 3) has <abc> for category <I1>, which is not a number'));
  });

  test('an empty cell is a missing value, which nan is not', async () => {
    const { data } = tableToData(await readCase('env_missing_one_gap'));
    expect(data.values.map((row) => row[0])).toEqual([2, null, 3]);
    expect(tableToData(readCsvData(',a,b\nA,,2\nB," ",3\nC,nan,4\n')).data.values).toEqual([[null, 2], [null, 3], [Number.NaN, 4]]);
  });

  test('an xlsx cell with only spaces is empty and does not move the later values', async () => {
    // pyDEA b3d7870 drops the cell and reads B as I1 = 7, I2 = 4, O1 = 9 (fork issue 15)
    const bytes = await writeXlsxFile([
      ['', 'I1', 'I2', 'O1', 'X'],
      ['A', 2, 3, 4, 5],
      ['B', '  ', 7, 4, 9],
    ]).toArrayBuffer();
    expect(tableToData(await readXlsxData(bytes)).data.values).toEqual([[2, 3, 4, 5], [null, 7, 4, 9]]);
  });

  test('the text nan is read as a number, and the run stops with pyDEA\'s message', async () => {
    const { data } = tableToData(await readCase('error_nan_cell'));
    expect(data.values[1]![0]).toBeNaN();
    const reference = loadReference('error_nan_cell');
    const message = 'DMU <B> has the value nan for category <I1>. Values must be finite numbers. Correct it, or stop using I1.';
    expect(reference.errors).toEqual([message]);
    expect(() => runDea(highs, data, makeParameters(reference.parameters))).toThrow(new DeaError(message));
  });

  test('duplicate DMU names: pyDEA\'s message, with the rows', async () => {
    const message = 'DMU <A> appears more than once, in rows 2 and 4.';
    expect(loadReference('error_duplicate_names').errors).toEqual([message]);
    const table = await readCase('error_duplicate_names');
    expect(() => tableToData(table)).toThrow(new DeaError(message));
    expect(() => tableToData(readCsvData('x,a\nA,1\nA,2\n'))).toThrow(new DeaError('DMU <A> appears more than once, in rows 2 and 3.'));
    // names are stripped before they are compared
    expect(() => tableToData(readCsvData('x,a\n1,1\n 1,2\n'))).toThrow(new DeaError('DMU <1> appears more than once, in rows 2 and 3.'));
  });

  test('as in Python, TRUE and 1 are the same DMU name', async () => {
    const bytes = await writeXlsxFile([
      ['', 'I', 'O'],
      [true, 1, 4],
      [1, 3, 5],
    ]).toArrayBuffer();
    const table = await readXlsxData(bytes);
    expect(() => tableToData(table)).toThrow(new DeaError('Some DMUs have the same name'));
    expect(nameText(new Date(Number.NaN))).toBe('Invalid Date');
  });

  test('a category that appears twice', () => {
    expect(() => tableToData(readCsvData(',a,b,a\nA,1,2,3\n'))).toThrow(new DeaError('Some of the input data is not correct: Category <a> appears more than once in the data'));
  });

  test('a date cell in an xlsx file', async () => {
    const bytes = await writeXlsxFile(
      [
        ['', 'I', 'O'],
        ['A', { value: new Date(Date.UTC(2026, 0, 2)), type: Date, format: 'yyyy-mm-dd' }, 3],
      ],
      { sheet: 'Data' },
    ).toArrayBuffer();
    const table = await readXlsxData(bytes);
    expect(() => tableToData(table)).toThrow(new DeaError('DMU <A> (row 2 of sheet <Data>) has a date for category <I>, which is not a number'));
  });

  test('TRUE and FALSE cells are 1 and 0, as Python\'s float() makes them', async () => {
    const bytes = await writeXlsxFile([
      ['', 'I', 'O'],
      ['A', true, false],
    ]).toArrayBuffer();
    expect(tableToData(await readXlsxData(bytes)).data.values).toEqual([[1, 0]]);
  });

  test('a date or TRUE/FALSE cell as a DMU name is text, and the solution can be written', async () => {
    const bytes = await writeXlsxFile([
      ['', 'I', 'O'],
      [{ value: new Date(Date.UTC(2020, 0, 1)), type: Date, format: 'yyyy-mm-dd' }, 2, 3],
      [true, 1, 4],
      ['B', 3, 5],
    ]).toArrayBuffer();
    const input = tableToData(await readXlsxData(bytes));
    expect(input.dmuNames).toEqual(['2020-01-01 00:00:00', 'True', 'B']);
    const params = makeParameters({ INPUT_CATEGORIES: 'I', OUTPUT_CATEGORIES: 'O', DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input' });
    const outcome = runDea(highs, input.data, params);
    const sheets = solutionSheets({ outcome, input, params, runDate: new Date(), seconds: 0 });
    expect(sheets.find((s) => s.name === 'Targets')!.writes.length).toBeGreaterThan(0);
  });

  test('date names keep fractional seconds, as Python prints a datetime', async () => {
    const date = (ms: number) => ({ value: new Date(Date.UTC(2020, 0, 1, 0, 0, 0, ms)), type: Date, format: 'yyyy-mm-dd hh:mm:ss' });
    const bytes = await writeXlsxFile([
      ['', 'I', 'O'],
      [date(250), 2, 3],
      [date(750), 1, 4],
    ]).toArrayBuffer();
    // Python: str(datetime(2020, 1, 1, 0, 0, 0, 250000)) is '2020-01-01 00:00:00.250000'
    expect(tableToData(await readXlsxData(bytes)).dmuNames).toEqual(['2020-01-01 00:00:00.250000', '2020-01-01 00:00:00.750000']);
  });

  test('a whole number too large to keep exactly is refused as a name, accepted as a value', async () => {
    // write-excel-file cannot write such a number: put its digits in the sheet's XML
    const withDigits = async (rows: (string | number)[][]) => {
      const zip = unzipSync(new Uint8Array(await writeXlsxFile(rows).toArrayBuffer()));
      zip['xl/worksheets/sheet1.xml'] = strToU8(strFromU8(zip['xl/worksheets/sheet1.xml']!).replace('<v>1234567</v>', '<v>9007199254740993</v>'));
      return zipSync(zip);
    };
    await expect(readXlsxData(await withDigits([['', 'I', 'O'], [1234567, 2, 3], ['B', 1, 4]]))).rejects.toThrow(
      new DeaError('The DMU name in row 2 of sheet <Sheet1> is the whole number 9007199254740993, which is too large to keep exactly. Store it as text'),
    );
    await expect(readXlsxData(await withDigits([['', 1234567, 'O'], ['A', 2, 3]]))).rejects.toThrow(
      new DeaError('The header in row 1 of sheet <Sheet1> is the whole number 9007199254740993, which is too large to keep exactly. Store it as text'),
    );
    // Python's float(9007199254740993) is 9007199254740992.0, as a value is used
    expect(tableToData(await readXlsxData(await withDigits([['', 'I', 'O'], ['A', 1234567, 3]]))).data.values).toEqual([[9007199254740992, 3]]);
  });

  test('MODEL_TYPE is read with Python\'s strip, as pyDEA does, to leave out WeightedData for SBM', async () => {
    const input = tableToData(readCsvData(',I,O\nA,1,2\nB,2,3\n'));
    const params = makeParameters({ INPUT_CATEGORIES: 'I', OUTPUT_CATEGORIES: 'O', DEA_FORM: 'env', MODEL_TYPE: 'SBM\u0085', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input' });
    const outcome = runDea(highs, input.data, params);
    expect(outcome.models[0]!.measure).toBe('SBM');
    const sheets = solutionSheets({ outcome, input, params, runDate: new Date(), seconds: 0 });
    expect(sheets.map((s) => s.name)).not.toContain('WeightedData');
  });

  test('the values a short row does not have are missing', async () => {
    const { data } = tableToData(readCsvData(',a,b\nA,1,2\nB,1\n'));
    expect(data.values).toEqual([[1, 2], [1]]);
    const outcome = runDea(highs, data, makeParameters({ INPUT_CATEGORIES: 'a', OUTPUT_CATEGORIES: 'b', DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input' }));
    expect(outcome.warnings).toEqual(['1 DMU(s) left out because of missing values: B (no value for b)']);
    expect(outcome.models[0]!.dmus.map((d) => d.name)).toEqual(['A']);
  });
});

describe('csv as Python reads it', () => {
  // expected values printed by Python 3.12: list(csv.reader(io.StringIO(text, newline=None)))
  test.each([
    ['a,b\n1,2', [['a', 'b'], ['1', '2']]],
    ['a,"b,c"\n"x""y",2', [['a', 'b,c'], ['x"y', '2']]],
    ['a"b,c\n1,2', [['a"b', 'c'], ['1', '2']]],
    ['"ab"c,d\n1,2', [['abc', 'd'], ['1', '2']]],
    ['a,b\r\n1,2\r\n', [['a', 'b'], ['1', '2']]],
    ['a,b\r1,2', [['a', 'b'], ['1', '2']]],
    ['"a\nb",c\n1,2', [['a\nb', 'c'], ['1', '2']]],
    ['a, "b"\n1,2', [['a', ' "b"'], ['1', '2']]],
    ['a,b\n\n1,2\n', [['a', 'b'], [], ['1', '2']]],
    ['"unterminated,x\n1,2', [['unterminated,x\n1,2']]],
    ['a,\n,b', [['a', ''], ['', 'b']]],
    ['"",""\n', [['', '']]],
    ['', []],
  ])('%j', (text, rows) => {
    expect(readPythonCsv(text)).toEqual(rows);
  });

  test('text is UTF-8, or Windows-1252 if it is not valid UTF-8; a byte order mark is dropped', () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xc3, 0xa9]))).toBe('aé');
    expect(decodeText(new Uint8Array([0x61, 0xe9, 0x0d, 0x0a, 0x80]))).toBe('aé\n€');
  });

  test('header and names are stripped, values read with Python\'s float()', () => {
    const table = readCsvData(' DMU , in ,out\n A ,1_000, 2e3 \nB,inf,.5\n');
    expect(table.categories).toEqual(['in', 'out']);
    expect(table.dmuColumnName).toBe('DMU');
    expect(table.rows.map((r) => [r.dmu, ...r.values])).toEqual([
      ['A', 1000, 2000],
      ['B', Infinity, 0.5],
    ]);
  });

  test('values in other scripts\' digits are numbers, as Python\'s float() reads them', () => {
    // Python: float('１２.５') == 12.5, float('١٢') == 12.0, float('𝟗') == 9.0
    expect(tableToData(readCsvData(',I,O\nA,１２.５,١٢\nB,𝟗,1_０\n')).data.values).toEqual([[12.5, 12], [9, 10]]);
  });

  test('empty rows and columns before the data are skipped', () => {
    const table = readCsvData('\n,,\n,,a,b\n,A,1,2\n,,,\n,B,3,4\n');
    expect(table.categories).toEqual(['a', 'b']);
    expect(table.rows.map((r) => [r.dmu, r.line, ...r.values])).toEqual([
      ['A', 4, 1, 2],
      ['B', 6, 3, 4],
    ]);
  });

  test('a header with only categories: the header cell above the DMU names is a category, so the first is dropped', () => {
    // pyDEA's rule: the first data row's DMU column is column 0, and the header has a category there
    const table = readCsvData('a,b\nA,1\n');
    expect(table.dmuColumnName).toBe('a');
    expect(table.categories).toEqual(['b']);
  });

  test('a file with only a header has no DMUs', () => {
    const table = readCsvData(',a,b\n');
    expect(table.rows).toEqual([]);
    // CSVReader.get_cell_value(row, -1) is the header's last cell, so pyDEA drops a category
    expect(table.categories).toEqual(['b']);
  });

  test('semicolon files with decimal commas (an addition to pyDEA, docs/differences.md)', () => {
    const table = readCsvData('DMU;in;out\nA;1,5;2\nB;0,25;1e3\nC;,5;3,\n');
    expect(table.delimiter).toBe(';');
    expect(table.rows.map((r) => [r.dmu, ...r.values])).toEqual([
      ['A', 1.5, 2],
      ['B', 0.25, 1000],
      ['C', 0.5, 3],
    ]);
    // a header with a comma is a comma file, as pyDEA reads it
    expect(readCsvData('a;b,c\nA;1,2\n').delimiter).toBe(',');
    // in a comma file, "1,5" is two cells
    expect(readCsvData(',a,b\nA,1,5\n').rows[0]!.values).toEqual([1, 5]);
    // a point groups thousands beside a decimal comma
    expect(readCsvData('DMU;a\nA;1.000,5\n').rows[0]!.values).toEqual([1000.5]);
  });
});

describe('the decimal mark of a semicolon file', () => {
  const values = (text: string, mark?: ',' | '.') => readCsvData(text, mark).rows.map((row) => row.values[0]);

  test.each([
    [['2,5', '1.234'], ','], [['1.234,5'], ','], [['1.234.567'], ','],
    [['2.5', '1,234'], '.'], [['1,234.5'], '.'], [['1,234,567'], '.'],
    [['1.234', '987'], 'ask'], [['2,5', '2.5'], 'ask'],
    [['987', '12'], null], [['abc', ''], null],
    // neither reading makes a number of these, so they decide nothing
    [['01.02.2025', '1 234,5', "1'234.5", '12.34,5'], null],
    // signs and exponents; an exponent has no thousands marks
    [['-1.234', '+1,234'], 'ask'], [['-2,5e3'], ','], [['1.234e5'], '.'],
    // both readings are the same number
    [['0.000'], null], [['0,000'], null], [['-0.000', '987'], null], [['0.000', '1.234'], 'ask'],
    // no number with thousands marks starts with 0
    [['2,5', '0.123'], 'ask'], [['0,123'], ','], [['0.123'], '.'], [['-0,123'], ','], [['0.123', '1.234'], '.'],
    [['012.345'], '.'], [['0.123,5'], null],
  ])('decimalMark(%j) is %s', (cells, mark) => expect(decimalMark(cells)).toBe(mark));

  test('an unclear value is asked about, and read as the answer says', () => {
    const text = 'DMU;a\nA;987\nB;1.234\nC;5.000\n';
    expect(readCsvData(text).decimalQuestion).toBe('1.234');
    // until the answer, the unclear values are not numbers
    expect(values(text)).toEqual([987, '1.234', '5.000']);
    expect(values(text, ',')).toEqual([987, 1234, 5000]);
    expect(values(text, '.')).toEqual([987, 1.234, 5]);
    expect(readCsvData(text, ',').decimalQuestion).toBeUndefined();
  });

  test('a file that shows its mark is not asked about', () => {
    const comma = readCsvData('DMU;a\nA;2,5\nB;1.234\nC;-1.234.567,891011\n');
    expect(comma.decimalQuestion).toBeUndefined();
    expect(comma.rows.map((r) => r.values[0])).toEqual([2.5, 1234, Number('-1234567.891011')]);
    const point = readCsvData('DMU;a\nA;2.5\nB;1,234\nC;1,234.5\n');
    expect(point.decimalQuestion).toBeUndefined();
    expect(point.rows.map((r) => r.values[0])).toEqual([2.5, 1234, 1234.5]);
    expect(readCsvData('DMU;a\nA;987\n').decimalQuestion).toBeUndefined();
  });

  test('a mixed file is asked about, and the values that do not fit the answer are not numbers', () => {
    const text = 'DMU;a\nA;2,5\nB;2.5\nC;12.34\n';
    // no value could be read both ways: the question is about the first that depends on the mark
    expect(readCsvData(text).decimalQuestion).toBe('2,5');
    // a value the table would read with a point gets a "?", so that it stays bad there and when saved
    expect(values(text, ',')).toEqual([2.5, '2.5?', '12.34?']);
    expect(values(text, '.')).toEqual(['2,5', 2.5, 12.34]);
    // the value that could be read both ways comes first
    expect(readCsvData('DMU;a\nA;2,5\nB;2.5\nC;1.234\n').decimalQuestion).toBe('1.234');
  });

  const cellsOf = (text: string, mark?: ',' | '.') => readCsvData(text, mark).rows.map((row) => row.values);

  test.each([
    ['DMU;I;O\nA;0.123;2,5\nB;0.456;3,5\n', [['0.123?', 2.5], ['0.456?', 3.5]], [[0.123, '2,5'], [0.456, '3,5']]],
    ['DMU;I;O\nA;0,123;2.5\n', [[0.123, '2.5?']], [['0,123', 2.5]]],
    ['DMU;I;O\nA;012.345;2,5\n', [['012.345?', 2.5]], [[12.345, '2,5']]],
  ])('a value that starts with 0 is never read as thousands: %j', (text, comma, point) => {
    // the two marks are both there, so it asks
    expect(readCsvData(text).decimalQuestion).toBeDefined();
    expect(cellsOf(text, ',')).toEqual(comma);
    expect(cellsOf(text, '.')).toEqual(point);
  });

  test('a value that starts with 0 shows its mark, and zero is zero under either', () => {
    for (const [text, value] of [['012.345', 12.345], ['0.123', 0.123], ['-0,123', -0.123]] as const) {
      const table = readCsvData(`DMU;a\nA;${text}\n`);
      expect(table.decimalQuestion).toBeUndefined();
      expect(table.rows[0]!.values).toEqual([value]);
    }
    for (const mark of [',', '.', undefined] as const) expect(cellsOf('DMU;a;b\nA;0.000;0,000\n', mark)).toEqual([[0, 0]]);
  });

  test.each([',', '.'] as const)('generated values written with "%s" are read as written, asked about or bad', (mark) => {
    const other = mark === ',' ? '.' : ',';
    // a small fixed-seed generator, so that a failure can be repeated
    let seed = 20261225;
    const below = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const digits = (count: number) => Array.from({ length: count }, () => below(10)).join('');
    const written = Array.from({ length: 4000 }, () => {
      const zeros = '0'.repeat(below(4) === 0 ? 1 + below(3) : 0);
      const whole = zeros + (below(5) === 0 ? '' : digits(1 + below(7))) || '0';
      const fraction = below(3) === 0 ? '' : below(5) === 0 ? '000' : digits(1 + below(6));
      const sign = below(8) === 0 ? '-' : '';
      const grouped = !whole.startsWith('0') && below(2) === 0 ? whole.replace(/\B(?=(\d{3})+$)/g, other) : whole;
      return {
        text: sign + grouped + (fraction && mark + fraction),
        value: Number(sign + whole + (fraction && `.${fraction}`)),
      };
    });
    // what can be read both ways: one mark, a first group that doesn't start with 0, then three digits
    const eitherWay = /^-?[1-9]\d{0,2}[.,]\d{3}$/;
    const wrong: string[] = [];
    for (const { text, value } of written) {
      const shown = decimalMark([text]);
      if (shown === other || (shown === 'ask' && !eitherWay.test(text))) wrong.push(`${text} shows ${shown}`);
      for (const answer of [mark, other] as const) {
        const read = cellsOf(`DMU;a\nA;${text}\n`, answer)[0]![0]!;
        // the other answer may only change a value that can be read both ways, which is what is asked
        const asked = answer === other && eitherWay.test(text);
        if (typeof read === 'string' ? answer === mark || cellKind(read) !== 'invalid' : !asked && !Object.is(read, value)) {
          wrong.push(`${text} read with ${answer} as ${read}`);
        }
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  test('only values decide the mark: not headings, DMU names or notes', () => {
    const table = readCsvData('2.5;a 1.234;b\n1.234;2;3\n2.5;4;5\n;;;;2.5\n');
    expect(table.delimiter).toBe(';');
    expect(table.decimalQuestion).toBeUndefined();
    expect(table.categories).toEqual(['a 1.234', 'b']);
  });

  test('comma files and xlsx files are read as before', async () => {
    const comma = readCsvData('DMU,a\nA,1.234\nB,"2,5"\n', ',');
    expect(comma.decimalQuestion).toBeUndefined();
    expect(comma.rows.map((r) => r.values[0])).toEqual([1.234, '2,5']);
    const bytes = await writeXlsxFile([[{ value: 'DMU' }, { value: 'a' }], [{ value: 'A' }, { value: '1.234' }]]).toArrayBuffer();
    const xlsx = await readDataFile('a.xlsx', new Uint8Array(bytes), '', ',');
    expect(xlsx.decimalQuestion).toBeUndefined();
    expect(xlsx.rows[0]!.values).toEqual([1.234]);
  });

  test.each([',', '.'] as const)('the table shows what was read, and a saved csv reads back the same: %s', (mark) => {
    const loaded = readCsvData('DMU;a;b\nA;1.234;1.234,5\nB;12.34;0,000001\nC;1,234;2.5\n', mark);
    const grid = gridFromTable(loaded);
    const reread = gridFromTable(readCsvData(dataToCsv(gridToSave(grid))));
    expect(reread.rows.map((r) => [r.name, ...r.values])).toEqual(grid.rows.map((r) => [r.name, ...r.values]));
    // the values that do not fit stay bad in the table and after saving
    const bad = (g: typeof grid) => g.rows.map((r) => r.values.map(cellKind).map((kind) => kind === 'invalid'));
    expect(bad(grid)).toEqual(
      mark === ','
        ? [[false, false], [true, false], [false, true]]
        : [[false, true], [false, true], [false, false]],
    );
    expect(bad(reread)).toEqual(bad(grid));
  });
});

/** Writes rows of text and numbers, '' for an empty cell, as csv or xlsx and reads them. */
async function readRowsAs(kind: 'csv' | 'xlsx', rows: (string | number)[][]) {
  if (kind === 'csv') return readCsvData(rows.map((row) => `${row.join(',')}\n`).join(''));
  const bytes = await writeXlsxFile(rows.map((row) => row.map((value) => (value === '' ? null : value)))).toArrayBuffer();
  return readXlsxData(bytes);
}

const named = (table: { rows: { dmu: unknown; values: unknown[] }[] }) => table.rows.map((row) => [row.dmu, ...row.values]);

describe('rows, spaces and names, as pyDEA reads them', () => {
  test('values stay in their columns without a name', () => {
    const table = readCsvData('DMU,I,O\nA,2,1\n,4,3\nC,5,5\n');
    expect(named(table)).toEqual([['A', 2, 1], ['', 4, 3], ['C', 5, 5]]);
    expect(table.rows.map((r) => r.line)).toEqual([2, 3, 4]);
  });

  test('the first row can be without a name', () => {
    const table = readCsvData('DMU,I,O\n,4,3\nC,5,5\n');
    expect(table.dmuColumnName).toBe('DMU');
    expect(table.categories).toEqual(['I', 'O']);
    expect(named(table)).toEqual([['', 4, 3], ['C', 5, 5]]);
  });

  test.each(['csv', 'xlsx'] as const)('a cell of only spaces is empty and keeps its place: %s', async (kind) => {
    const table = await readRowsAs(kind, [['DMU', 'I', 'O'], ['A', '  ', 1], ['  ', 4, 3]]);
    expect(named(table)).toEqual([['A', '', 1], ['', 4, 3]]);
  });

  test('a row without a name and without values is ignored', () => {
    // the last has something only outside the table's columns
    const table = readCsvData('\nDMU,I,O\nA,2,1\n,,\n , ,\n,,,note\nC,5,5\n');
    expect(named(table)).toEqual([['A', 2, 1], ['C', 5, 5]]);
    // numbered as a spreadsheet shows them, blank lines included
    expect(table.rows.map((r) => r.line)).toEqual([3, 7]);
  });

  test.each(['csv', 'xlsx'] as const)('a note left of the table is not in the names column: %s', async (kind) => {
    const table = await readRowsAs(kind, [['', 'DMU', 'I', 'O'], ['', 'A', 2, 1], ['', 'B', 4, 3], [], ['Source: Stats NZ', '  ', '  ']]);
    expect(table.dmuColumnName).toBe('DMU');
    expect(table.categories).toEqual(['I', 'O']);
    expect(named(table).slice(0, 2)).toEqual([['A', 2, 1], ['B', 4, 3]]);
    // the note is kept, as a DMU with no values
    const note = table.rows[2]!;
    expect(note.dmu).toBe('Source: Stats NZ');
    expect(note.values.every((v) => v === '')).toBe(true);
    expect(table.rows.map((r) => r.line)).toEqual([2, 3, 5]);
  });

  test.each(['csv', 'xlsx'] as const)('a value without a name beside a note is kept: %s', async (kind) => {
    const table = await readRowsAs(kind, [['', 'DMU', 'I', 'O'], ['', 'A', 2, 1], ['', '', 4, ''], ['Source: Stats NZ']]);
    expect(table.rows[1]!.dmu).toBe('');
    expect(table.rows[1]!.values[0]).toBe(4);
    expect(table.rows.map((r) => r.line)).toEqual([2, 3, 4]);
  });

  test.each(['csv', 'xlsx'] as const)('the names column without a heading, or with one filled cell in every row: %s', async (kind) => {
    expect(named(await readRowsAs(kind, [['', 'I', 'O'], ['A', 2, 1]]))).toEqual([['A', 2, 1]]);
    const single = await readRowsAs(kind, [['', 'DMU'], ['A'], ['B']]);
    expect(single.categories).toEqual(['DMU']);
    expect(single.rows.map((r) => r.dmu)).toEqual(['A', 'B']);
  });
});

describe('name problems', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => i + 2);

  test('none', () => {
    expect(describeNameProblems(['A', 'B'], [2, 3])).toBeNull();
  });

  test.each([
    [['A', 'B', 'C', 'A'], 'DMU <A> appears more than once, in rows 2 and 5.'],
    [[''], 'Row 2 has no DMU name.'],
    [['', ' ', ''], 'Rows 2, 3 and 4 have no DMU name.'],
    [Array<string>(7).fill(''), 'Rows 2, 3, 4 and 4 more have no DMU name.'],
    [Array<string>(5).fill('A'), 'DMU <A> appears more than once, in rows 2, 3, 4 and 2 more.'],
    [
      [...'AABBCC'],
      'DMU <A> appears more than once, in rows 2 and 3; DMU <B> appears more than once, in rows 4 and 5; DMU <C> appears more than once, in rows 6 and 7.',
    ],
    [
      [...'ABCDEFGABCDEFG'],
      'DMU <A> appears more than once, in rows 2 and 9; DMU <B> appears more than once, in rows 3 and 10; DMU <C> appears more than once, in rows 4 and 11; and 4 more.',
    ],
    [['A', '', 'A'], 'Row 3 has no DMU name. DMU <A> appears more than once, in rows 2 and 4.'],
  ])('%j', (names, message) => {
    expect(describeNameProblems(names, rows(names.length))).toBe(message);
  });

  test.each([
    ['DMU,I1,O1\nA,2,3\n,1,4\nC,3,5\n', 'Row 3 has no DMU name.'],
    // the rows are the file's, blank lines included
    ['\nDMU,I1,O1\nA,2,3\n\nB,1,4\nA,3,5\n', 'DMU <A> appears more than once, in rows 3 and 6.'],
    // names are checked before values
    ['DMU,I1,O1\nA,2,3\n,abc,4\n', 'Row 3 has no DMU name.'],
    ['DMU,I1,O1\nA,2,3\nA,,4\n', 'DMU <A> appears more than once, in rows 2 and 3.'],
  ])('reading %j for a run stops', (text, message) => {
    expect(() => tableToData(readCsvData(text))).toThrow(new DeaError(message));
  });

  test('a number cell and the same text are the same name, and the rows are the sheet\'s', async () => {
    const bytes = await writeXlsxFile([['', 'I', 'O'], [2019, 1, 4], [], ['2019', 3, 5]]).toArrayBuffer();
    const table = await readXlsxData(bytes);
    expect(() => tableToData(table)).toThrow(new DeaError('DMU <2019> appears more than once, in rows 2 and 4.'));
  });

  test.each([
    ['below the table', 'DMU,I1,O1\nA,2,3\nB,1,4\n\nSource: Stats NZ,,\n'],
    ['left of the table', ',DMU,I1,O1\n,A,2,3\n,B,1,4\n\nSource: Stats NZ\n'],
  ])('a note %s is left out of the run with a warning', (_, text) => {
    const { data } = tableToData(readCsvData(text));
    const result = runDea(highs, data, makeParameters({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input' }));
    expect(result.warnings).toContain('1 DMU(s) left out because of missing values: Source: Stats NZ (no value for I1, O1)');
    expect(result.models[0]!.dmus.map((d) => d.name)).toEqual(['A', 'B']);
  });
});

describe('xlsx', () => {
  test('the first sheet, or the named one', async () => {
    const file = caseDataPath('env_abs_harish');
    const bytes = fs.readFileSync(file);
    expect(await xlsxSheetNames(bytes)).toEqual(['Sheet1', 'Sheet2']);
    expect((await readXlsxData(bytes)).sheet).toBe('Sheet1');
    const second = await readXlsxData(bytes, 'Sheet2');
    expect(second.sheet).toBe('Sheet2');
    expect(second.categories[1]).toBe('STE');
    await expect(readXlsxData(bytes, 'Nope')).rejects.toThrow(new DeaError('The workbook has no sheet named <Nope>'));
  });

  test('whitespace text, as openpyxl and pyDEA treat it', async () => {
    const bytes = await writeXlsxFile([
      [' ', ' a ', 'b'],
      ['A', 1, 2],
    ]).toArrayBuffer();
    const table = await readXlsxData(bytes);
    // a whitespace cell is empty
    expect(table.dmuColumnName).toBeNull();
    expect(table.categories).toEqual(['a', 'b']);
  });

  test('a CR LF line break in a cell reads as a line feed, as openpyxl reads it', async () => {
    const written = await writeXlsxFile([['', 'I', 'O'], ['A~b', 1, 2]]).toArrayBuffer();
    const files = unzipSync(new Uint8Array(written));
    // openpyxl on Windows writes the two bytes into the XML as they are
    for (const [name, content] of Object.entries(files)) files[name] = strToU8(strFromU8(content).replace('A~b', 'A\r\nb'));
    expect((await readXlsxData(zipSync(files))).rows[0]!.dmu).toBe('A\nb');
  });

  test('a file that is not an xlsx workbook', async () => {
    await expect(readXlsxData(new Uint8Array([1, 2, 3]))).rejects.toThrow(DeaError);
    await expect(xlsxSheetNames(new Uint8Array([1, 2, 3]))).rejects.toThrow(DeaError);
  });
});

test('the file type comes from the extension', async () => {
  expect(fileExtension('C:\\data\\x.y.CSV')).toBe('.CSV');
  expect(fileExtension('.hidden')).toBe('');
  expect(fileExtension('dir.d/file')).toBe('');
  // case is ignored (pyDEA reads only .xlsx and .csv in lower case)
  expect((await readDataFile('DATA.CSV', new TextEncoder().encode(',a\nA,1\n'))).categories).toEqual(['a']);
  await expect(readDataFile('data.xls', new Uint8Array())).rejects.toThrow(new DeaError('.xls format is not supported'));
});

test('a data file with no extension is read by its content, as pyDEA b3d7870 does', async () => {
  expect((await readDataFile('data', new TextEncoder().encode(',a\nA,1\n'))).categories).toEqual(['a']);
  const xlsx = new Uint8Array(await writeXlsxFile([['', 'a'], ['A', 1]]).toArrayBuffer());
  expect((await readDataFile('data', xlsx)).categories).toEqual(['a']);
  expect(detectFileFormat('data', xlsx)).toBe('xlsx');
  expect(detectFileFormat('data', new Uint8Array())).toBe('csv');
  expect(detectFileFormat('new', undefined, 'xlsx')).toBe('xlsx');
  expect(() => detectFileFormat('data', zipSync({ 'a.txt': new Uint8Array([1]) }))).toThrow(new DeaError('File data is an archive but not an xlsx workbook'));
  expect(() => detectFileFormat('new')).toThrow(new DeaError('Cannot determine format of new: it has no extension and does not exist'));
});

describe('columns with values but no heading, as pyDEA reads them', () => {
  const warning = (letter: string) => `Column ${letter} has values but no heading. Type a heading to use it.`;

  test.each(['csv', 'xlsx'] as const)('%s: kept with an empty heading, and named by the file\'s letter', async (kind) => {
    const table = await readRowsAs(kind, [[''], ['DMU', 'I', '', 'O'], ['A', 2, 5, 1], ['B', 4, 1, 3]]);
    expect(table.categories).toEqual(['I', '', 'O']);
    expect(table.columns).toEqual([2, 3, 4]);
    expect(named(table)).toEqual([['A', 2, 5, 1], ['B', 4, 1, 3]]);
    expect(table.rows.map((r) => r.line)).toEqual([3, 4]);
    expect(describeBlankHeadings(table)).toEqual([warning('C')]);
  });

  test('a heading of only spaces is no heading; the first and last columns and a table starting in column B', () => {
    const table = readCsvData(',DMU,  ,I,,\n,A,5,2,7,8\n,B,1,4,6\n');
    expect(table.categories).toEqual(['', 'I', '', '']);
    expect(table.columns).toEqual([3, 4, 5, 6]);
    expect(describeBlankHeadings(table)).toEqual([warning('C'), warning('E'), warning('F')]);
  });

  test('an empty column without a heading is not loaded or reported', () => {
    const table = readCsvData('DMU,I,,O,\nA,2,,1,\nB,4, ,3,\n');
    expect(table.categories).toEqual(['I', 'O']);
    expect(table.columns).toEqual([2, 4]);
    expect(describeBlankHeadings(table)).toEqual([]);
  });

  test('a cell alone in its row right of the table is a note, unless its column has values beside other cells', () => {
    const note = readCsvData('DMU,I,O\nA,2,1\n,,,,checked\nB,4,3\n');
    expect(note.categories).toEqual(['I', 'O']);
    expect(named(note)).toEqual([['A', 2, 1], ['B', 4, 3]]);
    // the column of the lone value has a value in row 3 beside other cells, so both belong to it
    const column = readCsvData('DMU,I,O\n,,,9\nA,2,1,7\nB,4,3\n,,,8\n');
    expect(column.categories).toEqual(['I', 'O', '']);
    expect(column.rows.map((r) => [r.line, ...r.values])).toEqual([[2, '', '', 9], [3, 2, 1, 7], [4, 4, 3], [5, '', '', 8]]);
    // a lone cell under a heading is a row of the table
    expect(named(readCsvData('DMU,I,O\nA,2,1\n,,5\n'))).toEqual([['A', 2, 1], ['', '', 5]]);
  });

  test('a row whose only values are in columns without a heading needs no name and never reaches the model', () => {
    const table = readCsvData('DMU,I,O\nA,2,1\nB,4,3\n,,,,Source:,Stats NZ\n,,,,Source:,Stats NZ\n');
    expect(table.categories).toEqual(['I', 'O', '', '']);
    expect(table.rows.map((r) => r.line)).toEqual([2, 3, 4, 5]);
    expect(tableToData(table)).toEqual({
      data: { dmus: ['A', 'B'], categories: ['I', 'O'], values: [[2, 1], [4, 3]] },
      dmuNames: ['A', 'B'],
    });
  });

  test('the model receives the headed columns only, and text without a heading is never read as a number', () => {
    const table = readCsvData('DMU,I,,O,\nA,2,x,1,-4\nB,4,y,3,\n');
    expect(tableToData(table).data).toEqual({ dmus: ['A', 'B'], categories: ['I', 'O'], values: [[2, 1], [4, 3]] });
  });

  test('a row with a name whose only values are in a column without a heading is a DMU without values', () => {
    const { data } = tableToData(readCsvData('DMU,I,,O\nA,2,,1\nB,,7,\n'));
    expect(data.dmus).toEqual(['A', 'B']);
    expect(data.values).toEqual([[2, 1], [null, null]]);
  });
});

describe('a title above the headings (spec section 6)', () => {
  const TITLE = 'Bank branches 2025,,\n\nDMU,I,O\nA,2,1\nB,4,3\n';
  const guessOf = (text: string) => readCsvData(text).titleGuess;
  const bytes = (text: string) => new TextEncoder().encode(text);

  test('is suspected, and skipped when the heading row is given', async () => {
    expect(guessOf(TITLE)).toEqual({ title: 'Bank branches 2025', titleRow: 1, headingRow: 3, headings: ['DMU', 'I', 'O'] });
    const table = await readDataFile('t.csv', bytes(TITLE), '', undefined, 3);
    expect(table.categories).toEqual(['I', 'O']);
    expect(table.dmuColumnName).toBe('DMU');
    expect(table.rows.map((row) => row.line)).toEqual([4, 5]);
    expect(table.titleGuess).toBeUndefined();
  });

  test.each(['DMU,I,O\nA,2,1\n', 'I\nA,2\n', 'Title,2025\nDMU,I,O\nA,2,1\n', '', 'Title\nDMU,I\nA,2\n'])('is not suspected in %j', (text) => {
    expect(guessOf(text)).toBeUndefined();
  });

  test('a title and a subtitle offer the row below both, keeping the file\'s row numbers past blank lines', () => {
    const text = '\nBank branches 2025\nStaff and loans\n\nDMU,I,O\nA,2,1\n';
    expect(guessOf(text)).toEqual({ title: 'Bank branches 2025', titleRow: 2, headingRow: 5, headings: ['DMU', 'I', 'O'] });
  });

  test('everything above the heading row is ignored: the names column, notes and columns without a heading', async () => {
    // a title left of the table, and a subtitle with two cells
    const text = 'Title\n,,,,,by me\n,DMU,I,O\n,A,2,1\n';
    const table = await readDataFile('t.csv', bytes(text), '', undefined, 3);
    expect(table.categories).toEqual(['I', 'O']);
    expect(table.columns).toEqual([3, 4]);
    expect(describeBlankHeadings(table)).toEqual([]);
    expect(table.rows.map((row) => [row.dmu, ...row.values, row.line])).toEqual([['A', 2, 1, 4]]);
  });

  test('a heading left of the DMU names is not a category, as in pyDEA', () => {
    // only a cell alone in its row, such as a title read as the headings, can be left of the names
    const table = readCsvData('Bank data,,,\n,DMU,I,O\n,A,2,1\n');
    expect(table.categories).toEqual(['', '']);
    expect(table.columns).toEqual([3, 4]);
    expect(table.rows.map((row) => [row.dmu, ...row.values])).toEqual([['DMU', 'I', 'O'], ['A', 2, 1]]);
    expect(gridToSave(gridFromTable(table)).header).toEqual(['', '', '']);
  });

  test('the title is shown on one line and cut short, a date without midnight, and numbers as category names are', async () => {
    const long = `"Bank\n  branches\t${'x'.repeat(100)}"\nDMU,I,O\nA,2,1\n`;
    const title = guessOf(long)!.title;
    expect(title).toBe(`Bank branches ${'x'.repeat(65)}\u2026`);
    expect([...title]).toHaveLength(80);
    // counted in characters, not UTF-16 units
    expect([...guessOf(`${'\u{1D54F}'.repeat(100)}\nDMU,I,O\n`)!.title]).toHaveLength(80);
    const xlsx = async (cell: Date | number) => {
      const title: Row = [cell instanceof Date ? { value: cell, type: Date, format: 'yyyy-mm-dd' } : { value: cell, type: Number }];
      const headings: Row = [{ value: 'DMU', type: String }, { value: 5, type: Number }, { value: 'O', type: String }];
      const sheet = await writeXlsxFile([title, headings]).toArrayBuffer();
      return (await readXlsxData(sheet)).titleGuess;
    };
    expect(await xlsx(new Date(Date.UTC(2025, 0, 31)))).toMatchObject({ title: '2025-01-31', headings: ['DMU', '5', 'O'] });
    expect((await xlsx(new Date(Date.UTC(2025, 0, 31, 13, 30))))?.title).toBe('2025-01-31 13:30:00');
    expect((await xlsx(2025))?.title).toBe('2025');
  });

  test('the messages are pyDEA\'s', () => {
    const guess = guessOf(TITLE)!;
    expect(describeTitle(guess)).toBe('Row 1 looks like a title: Bank branches 2025. Use row 3 as the headings? Row 3 has: DMU, I, O.');
    // for pasted cells, whose rows are not those of a file
    expect(describeTitle(guess, 'paste')).toBe('Row 1 of the pasted cells looks like a title: Bank branches 2025. Use row 3 as the headings? Row 3 has: DMU, I, O.');
    expect(describeLeftOutRows(guess, 'paste')).toBe('Rows 1 to 2 of the pasted cells, above the headings, were left out. Saved data will not include them.');
    expect(describeLeftOutRows(guess)).toBe('Rows 1 to 2, above the headings, were left out. Saved data will not include them.');
    expect(describeLeftOutRows(guessOf('T\nDMU,I,O\n')!)).toBe('Row 1, above the headings, was left out. Saved data will not include it.');
  });

  test.each([
    ['padded with semicolons', 'Bank branches 2025;;\nDMU;I;O\nA;2,5;1\n'],
    ['typed without them', 'Bank branches 2025\nDMU;I;O\nA;2,5;1\n'],
    ['with a comma, padded', 'Banks, 2025;;\nDMU;I;O\nA;2,5;1\n'],
    ['with a subtitle', 'Banks, 2025;;\nStaff, loans;;\nDMU;I;O\nA;2,5;1\n'],
  ])('in a semicolon file, a title %s does not decide the delimiter', async (_, text) => {
    const guess = guessOf(text)!;
    expect(guess.headings).toEqual(['DMU', 'I', 'O']);
    const table = readCsvData(text, undefined, guess.headingRow);
    expect(table.delimiter).toBe(';');
    expect(table.categories).toEqual(['I', 'O']);
    expect(table.rows.map((row) => row.values)).toEqual([[2.5, 1]]);
  });

  test('a comma file is still read with commas, whatever semicolons its title or notes have', () => {
    const report = readCsvData('Report; final\nDMU,I,O\nA,2,1\n');
    expect(report.delimiter).toBe(',');
    expect(report.titleGuess?.headings).toEqual(['DMU', 'I', 'O']);
    // a footer note with semicolons is not a semicolon file's headings
    const notes = readCsvData('DMU,I,O\nA,2,1\nSource: a; b; c\n');
    expect(notes.delimiter).toBe(',');
    expect(notes.categories).toEqual(['I', 'O']);
    expect(notes.titleGuess).toBeUndefined();
    // nor does a note with commas in a semicolon file make it a comma file
    const commasInNote = readCsvData('DMU;I;O\nSee, page, 3\nA;1;2\n');
    expect(commasInNote.delimiter).toBe(';');
    expect(commasInNote.categories).toEqual(['I', 'O']);
    const titledNotes = readCsvData('Bank branches\nDMU,I,O\nA,2,1\nSource: a; b; c\n');
    expect(titledNotes.delimiter).toBe(',');
    expect(titledNotes.titleGuess?.headings).toEqual(['DMU', 'I', 'O']);
    // decimal commas make a semicolon file's rows long enough, read with commas, to look like a table below a title
    const decimals = readCsvData('DMU;I;O\nA;1,5;2,5\n');
    expect(decimals.delimiter).toBe(';');
    expect(decimals.titleGuess).toBeUndefined();
  });

  test.each([
    ['a padded title and commas in the headings', 'Title;;\nDMU;Staff, FTE;Loans\nA;2;1\nB;4;3\n', ';'],
    ['commas in two headings and decimal commas', 'Title;;\nDMU;Staff, FTE;Loans, $m\nA;2,5;7,3\n', ';'],
    ['a padded title and a footer with commas', 'Bank branches;;\nDMU;I;O\nA;2;1\nSource: Stats NZ, 2025, table 3\n', ';'],
    ['a typed title with a semicolon and a footer with commas', 'Costs; 2025\nDMU;I;O\nA;2;1\nSource: Stats NZ, 2025, table 3\n', ';'],
    ['a comma title with a semicolon and a footer with one', 'Report; final\nDMU,I,O\nA,2,1\nSource: a; b\n', ','],
    ['a comma title with a semicolon and a name with one', 'Report; final\nDMU,I,O\nA; north,2,1\n', ','],
    ['a semicolon file without a title, with a note with commas under its headings', 'DMU;I;O\nSee, page, 3\nA;1,5;2,5\n', ';'],
  ])('the separator of a file with %s', (_, text, delimiter) => {
    const first = readCsvData(text);
    expect(first.delimiter).toBe(delimiter);
    const headingRow = first.titleGuess?.headingRow;
    if (headingRow !== undefined) expect(readCsvData(text, undefined, headingRow).delimiter).toBe(delimiter);
  });

  test('Yes, No and the decimal mark answer read a file with the separator behind the question', () => {
    let seed = 5;
    const pick = <T>(list: T[]) => list[(seed = (seed * 48271) % 2147483647) % list.length]!;
    let asked = 0;
    for (let n = 0; n < 3000; n++) {
      const d = pick([',', ';']);
      const quote = (cell: string) => (cell.includes(d) && pick([true, false]) ? `"${cell}"` : cell);
      const title = pick(['Title', 'Banks, 2025', 'Report; final', 'a; b; c', 'Staff, loans, 2025']) + pick([d + d, '']);
      const headings = ['DMU', pick(['I', 'Staff, FTE', 'Staff; FTE']), pick(['O', 'Loans, $m', 'Loans; $m'])].map(quote);
      const row = () => [pick(['A', 'A; north', 'B, south']), pick(['2', '2,5', '1.234']), pick(['1', '7.3'])].map(quote);
      const footer = pick(['', 'Source: a; b; c', 'Source: Stats NZ, 2025, table 3', `Source${d}x`]);
      const text = [title, headings.join(d), row().join(d), row().join(d), footer, ''].join('\n');
      const first = readCsvData(text);
      const answered = readCsvData(text, ',');
      expect(answered.delimiter, text).toBe(first.delimiter);
      expect(answered.rows.map((r) => r.line), text).toEqual(first.rows.map((r) => r.line));
      if (!first.titleGuess) continue;
      asked++;
      const table = readCsvData(text, undefined, first.titleGuess.headingRow);
      expect(table.delimiter, text).toBe(first.delimiter);
      const named = [table.dmuColumnName, ...table.categories].filter((name) => name !== '' && name !== null);
      expect(named.map((name) => nameText(name!)), text).toEqual(first.titleGuess.headings);
    }
    expect(asked).toBeGreaterThan(500);
  });

  test('a title row and a headings row do not decide the decimal mark of a semicolon file', () => {
    // above the headings a comma decimal, and in them a number with a point
    const text = 'Costs;;\n2,5;;\nDMU;2.5;O\nA;1.234;987\n';
    expect(guessOf(text)!.headingRow).toBe(3);
    const table = readCsvData(text, undefined, 3);
    expect(table.categories).toEqual(['2.5', 'O']);
    expect(table.decimalQuestion).toBe('1.234');
    expect(readCsvData(text, '.', 3).rows.map((row) => row.values)).toEqual([[1.234, 987]]);
  });
});

test('no data file of the reference cases looks like it has a title', async () => {
  for (const name of referenceCases()) expect((await readCase(name)).titleGuess, name).toBeUndefined();
});
