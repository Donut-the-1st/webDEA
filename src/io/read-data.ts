/**
 * Reading DEA data from xlsx and csv files, as pyDEA's read_data does
 * (pyDEA/core/data_processing/read_data.py), and turning it into the data a
 * run uses, as its convert_to_dictionary does.
 *
 * The first non-empty row holds the categories, and its non-empty cells
 * decide which columns are read. In each later non-empty row the first
 * non-empty cell is the DMU name. If the header cell above the first data
 * row's DMU name is not empty, it names the DMU column and the first
 * category is dropped.
 */
import readXlsxFile, { readSheet, SheetNotFoundError } from 'read-excel-file/universal-single-thread';
import { DeaError, pyFloat, pyStrip } from '../core/params.ts';
import type { SourceData } from '../core/data.ts';
import { unzipSync } from 'fflate';
import { decodeText, readPythonCsv } from './text.ts';

/** A DMU or category name: text, or a number when an xlsx cell holds one (pyDEA keeps its type). */
export type Name = string | number;

/** A cell as read from the file. */
export type Cell = string | number | boolean | Date | null;

/** A data value of a DMU row before conversion to a number: what pyDEA's extract_coefficients returns. */
export type RawValue = number | string | boolean | Date;

export interface DataRow {
  /** The DMU name: stripped text, or a number from an xlsx cell. */
  dmu: Name;
  /** The values of the category columns, in column order; '' for an empty cell, text that is not a number as text. */
  values: RawValue[];
  /** The row's number in the file or sheet (1 for the first row), for messages. */
  line: number;
  /**
   * The DMU name's identity as a Python dict key, from the cell as read:
   * TRUE equals 1, a date equals the same date, text never equals a number.
   */
  key: string;
}

/** The data of a file as pyDEA reads it, before the values are checked. */
export interface DataTable {
  categories: Name[];
  /** The header of the DMU column, or null if there is none. */
  dmuColumnName: Name | null;
  rows: DataRow[];
  /** The sheet the data was read from ('' for csv). */
  sheet: string;
  /** The csv delimiter (',' or ';'); undefined for xlsx. */
  delimiter?: ',' | ';';
}

/** What pyDEA's readers report about a cell (XLSXReader and CSVReader). */
interface CellReader {
  /** cell_is_not_empty and cell_is_not_blank */
  isPresent(cell: Cell): boolean;
  isValidText(cell: Cell): boolean;
  isText(cell: Cell): boolean;
  /** Converts stripped text to a number if it is one (Python float()), else returns it. */
  toValue(text: string): number | string;
}

const xlsxReader: CellReader = {
  // read-excel-file returns error cells (#DIV/0! and so on) as null; openpyxl's
  // cell_is_not_blank makes pyDEA treat them as empty too
  isPresent: (cell) => cell !== null && cell !== '',
  isValidText: (cell) => typeof cell === 'string' && pyStrip(cell) !== '',
  isText: (cell) => typeof cell === 'string',
  toValue: (text) => pyFloatOrText(text),
};

function csvReader(delimiter: ',' | ';'): CellReader {
  return {
    isPresent: (cell) => cell !== '',
    isValidText: (cell) => cell !== '',
    isText: () => true,
    toValue: (text) => {
      const value = pyFloatOrText(text);
      // a semicolon file may use decimal commas (docs/differences.md)
      if (typeof value === 'string' && delimiter === ';' && DECIMAL_COMMA.test(text)) return pyFloat(text.replace(',', '.'));
      return value;
    },
  };
}

const DECIMAL_COMMA = /^[+-]?(?:\d+,\d*|,\d+)(?:[eE][+-]?\d+)?$/;

function pyFloatOrText(text: string): number | string {
  try {
    return pyFloat(text);
  } catch (error) {
    if (error instanceof DeaError) return text;
    throw error;
  }
}

/** Python's truth value of a cell (pyDEA tests `if dmu_name:`). */
function truthy(cell: Cell | undefined): boolean {
  return cell !== null && cell !== undefined && cell !== '' && cell !== 0 && cell !== false;
}

/**
 * pyDEA's read_data on rows of cells. `headerCell` is pyDEA's get_cell_value
 * for the header row and a column index, which differs between its readers.
 */
function readRows(grid: Cell[][], reader: CellReader, headerCell: (row: Cell[], column: number) => Cell | undefined): Omit<DataTable, 'sheet'> {
  let categories: Name[] = [];
  let columns: number[] = [];
  let header: Cell[] | null = null;
  let dmuColumn = -1;
  const rows: DataRow[] = [];
  const firsts: number[] = [];
  grid.forEach((row, index) => {
    if (!row.some((cell) => reader.isPresent(cell) || reader.isValidText(cell))) return;
    if (!header) {
      header = row;
      // extract_categories
      row.forEach((cell, column) => {
        if (!reader.isPresent(cell)) return;
        columns.push(column);
        categories.push(reader.isValidText(cell) ? pyStrip(cell as string) : typeof cell === 'number' || typeof cell === 'string' ? cell : nameText(cell as boolean | Date));
      });
      return;
    }
    // extract_coefficients
    const first = row.findIndex((cell) => reader.isPresent(cell));
    let dmu: Name = '';
    let key = 'string:';
    let column = -1;
    const values: RawValue[] = [];
    row.forEach((cell, c) => {
      if (c === first) {
        if (!reader.isText(cell)) {
          dmu = typeof cell === 'number' ? cell : nameText(cell as boolean | Date);
          key = cellKey(cell);
          column = c;
        } else if (reader.isValidText(cell)) {
          dmu = pyStrip(cell as string);
          key = `string:${dmu}`;
          column = c;
        }
      } else if (first >= 0 && c > first && columns.includes(c)) {
        if (reader.isPresent(cell)) {
          if (!reader.isText(cell)) values.push(cell as RawValue);
          else if (reader.isValidText(cell)) values.push(reader.toValue(pyStrip(cell as string)));
          // a cell with only spaces is empty. pyDEA drops it, which moves the
          // row's later values one column left (fork issue 15, docs/differences.md)
          else values.push('');
        } else values.push('');
      }
    });
    if (dmuColumn === -1) dmuColumn = column;
    rows.push({ dmu, values, line: index + 1, key });
    firsts.push(first);
  });
  let dmuColumnName: Name | null = null;
  if (header) {
    const cell = headerCell(header, dmuColumn);
    if (truthy(cell)) {
      dmuColumnName = typeof cell === 'string' || typeof cell === 'number' ? cell : nameText(cell as boolean | Date);
      categories.shift();
    }
  }
  if (!header) categories = [];
  // A row's first value is its DMU name. If the name cell is empty, a data
  // value is taken for the name and the others end up one category to the
  // left, which now looks like a missing value at the end. pyDEA solves with
  // the shifted row (docs/differences.md)
  if (rows.some((_, r) => columns.filter((c) => c > firsts[r]!).length !== categories.length)) {
    const nameColumn = Math.min(...firsts);
    const blank = Math.max(firsts.findIndex((first) => first > nameColumn), 0);
    throw new DeaError(`Row ${rows[blank]!.line} has no DMU name, so its values can't be matched to the categories`);
  }
  return { categories, dmuColumnName, rows };
}

/**
 * Reads csv text. A file whose first non-empty row has semicolons and no
 * commas is read with ';' as the delimiter and accepts decimal commas
 * (docs/differences.md); any other file is read as pyDEA reads it.
 */
export function readCsvData(text: string): DataTable {
  let delimiter: ',' | ';' = ',';
  let grid = readPythonCsv(text, ',');
  const firstRow = grid.find((row) => row.some((cell) => cell !== ''));
  if (firstRow && firstRow.length === 1 && firstRow[0]!.includes(';')) {
    delimiter = ';';
    grid = readPythonCsv(text, ';');
  }
  // CSVReader.get_cell_value: the header row's cell, the last one for column -1
  const table = readRows(grid, csvReader(delimiter), (row, column) => (column < row.length ? row.at(column) : undefined));
  return { ...table, sheet: '', delimiter };
}

/** The sheet names of an xlsx file, in workbook order. */
export async function xlsxSheetNames(bytes: Uint8Array | ArrayBuffer): Promise<string[]> {
  const input = toUint8Array(bytes);
  try {
    // asking for a sheet number past the end reads the workbook's sheet list
    // but no sheet's cells; the error carries the names
    await readSheet(input, Number.MAX_SAFE_INTEGER);
  } catch (error) {
    const sheets: unknown = error instanceof SheetNotFoundError ? (error as SheetNotFoundError & { sheets?: unknown }).sheets : undefined;
    if (Array.isArray(sheets) && sheets.every((name) => typeof name === 'string')) return sheets;
    if (!(error instanceof SheetNotFoundError)) throw unreadable(error);
  }
  // not reached with read-excel-file 9.3; read every sheet if a later version differs
  try {
    return (await readXlsxFile(input)).map((s) => s.sheet);
  } catch (error) {
    throw unreadable(error);
  }
}

function toUint8Array(bytes: Uint8Array | ArrayBuffer): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

function unreadable(error: unknown): DeaError {
  return new DeaError(`The file cannot be read as an xlsx workbook: ${error instanceof Error ? error.message : String(error)}`);
}

/** The cells of one sheet; only that sheet is parsed. */
async function readXlsxSheet(bytes: Uint8Array, sheet: string) {
  try {
    // numbers come back as their text, so integers and decimals can be told
    // apart as openpyxl does; trim: false keeps the text as it is
    return await readSheet<{ text: string }>(bytes, sheet, { trim: false, parseNumber: (text) => ({ text }) });
  } catch (error) {
    // pyDEA stops with openpyxl's KeyError "Worksheet <name> does not exist."
    if (error instanceof SheetNotFoundError) throw new DeaError(`The workbook has no sheet named <${sheet}>`);
    throw unreadable(error);
  }
}

/** openpyxl's reading of a number cell: an int if the text has no '.', 'e' or 'E', else a float. */
function xlsxNumber(text: string): number {
  return /[.eE]/.test(text) ? pyFloat(text) : Number(text);
}

/** Reads the named sheet of an xlsx file, or the first sheet if no name is given (pyDEA's XLSXReader). */
export async function readXlsxData(bytes: Uint8Array | ArrayBuffer, sheet = ''): Promise<DataTable> {
  const input = toUint8Array(bytes);
  let name = sheet;
  if (!name) {
    const names = await xlsxSheetNames(input);
    if (names.length === 0) throw new DeaError('The workbook has no sheets');
    name = names[0]!;
  }
  const data = await readXlsxSheet(input, name);
  // whole numbers too large for a double, by position, to refuse them as names
  const largeIntegers = new Map<string, string>();
  const grid: Cell[][] = data.map((row, r) =>
    row.map((cell, c) => {
      if (cell === null || typeof cell !== 'object' || cell instanceof Date) return cell;
      const value = xlsxNumber(cell.text);
      if (!/[.eE]/.test(cell.text) && !Number.isSafeInteger(value)) largeIntegers.set(`${r},${c}`, cell.text);
      return value;
    }),
  );
  // XLSXReader.get_cell_value: the cell in the header row (openpyxl fails for
  // column -1, which happens only with no DMU name in the first data row; the
  // header then counts as having no DMU column name)
  const table = readRows(grid, xlsxReader, (row, column) => (column >= 0 ? (row[column] ?? null) : null));
  if (largeIntegers.size) checkNameIntegers(grid, table, name, largeIntegers);
  return { ...table, sheet: name };
}

/**
 * openpyxl reads a whole number cell as a Python int, which keeps every
 * digit; a JavaScript number does not above 2^53, so two such DMU names
 * could become one. Such a number is fine as a value (pyDEA turns values
 * into floats too) but is refused as a DMU or category name
 * (docs/differences.md).
 */
function checkNameIntegers(grid: Cell[][], table: Omit<DataTable, 'sheet'>, sheet: string, largeIntegers: Map<string, string>): void {
  const present = (cell: Cell) => xlsxReader.isPresent(cell) || xlsxReader.isValidText(cell);
  const refuse = (what: string, r: number, c: number) => {
    const text = largeIntegers.get(`${r},${c}`);
    if (text === undefined) return;
    throw new DeaError(
      `The ${what} in row ${r + 1} of sheet <${sheet}> is the whole number ${text}, which is too large to keep exactly. Store it as text`,
    );
  };
  const header = grid.findIndex((row) => row.some(present));
  if (header >= 0) grid[header]!.forEach((cell, c) => refuse('header', header, c));
  for (const row of table.rows) {
    const r = row.line - 1;
    refuse('DMU name', r, grid[r]!.findIndex((cell) => xlsxReader.isPresent(cell)));
  }
}

/** The extension of a file name, as Python's os.path.splitext gives it. */
export function fileExtension(fileName: string): string {
  const base = fileName.slice(Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\')) + 1);
  const dot = base.lastIndexOf('.');
  // leading dots are not an extension
  return dot > 0 && base.slice(0, dot).replace(/\./g, '') !== '' ? base.slice(dot) : '';
}

export type FileFormat = 'xlsx' | 'csv';

/** Whether bytes are a zip file holding xl/workbook.xml: an xlsx workbook (pyDEA's _format_from_content). */
function zipHasWorkbook(bytes: Uint8Array): boolean {
  let found = false;
  try {
    unzipSync(bytes, {
      filter: (file) => {
        if (file.name === 'xl/workbook.xml') found = true;
        return false;
      },
    });
  } catch {
    return false;
  }
  return found;
}

/**
 * pyDEA's file_format.detect_file_format: a .xlsx or .csv extension (case
 * ignored) decides the format; with no extension, an existing file's bytes
 * do (a zip file holding xl/workbook.xml is xlsx, anything else csv) and a
 * new file gets `defaultFormat`. Any other extension is refused with
 * "<ext> format is not supported".
 */
export function detectFileFormat(fileName: string, bytes?: Uint8Array | ArrayBuffer, defaultFormat?: FileFormat): FileFormat {
  const extension = fileExtension(fileName);
  if (extension) {
    const format = extension.slice(1).toLowerCase();
    if (format === 'xlsx' || format === 'csv') return format;
    throw new DeaError(`.${format} format is not supported`);
  }
  if (bytes !== undefined) {
    const input = toUint8Array(bytes);
    const zip = input.length >= 4 && input[0] === 0x50 && input[1] === 0x4b && input[2] === 0x03 && input[3] === 0x04;
    if (!zip) return 'csv';
    if (zipHasWorkbook(input)) return 'xlsx';
    throw new DeaError(`File ${fileName} is an archive but not an xlsx workbook`);
  }
  if (defaultFormat) return defaultFormat;
  throw new DeaError(`Cannot determine format of ${fileName}: it has no extension and does not exist`);
}

/**
 * Reads a data file as pyDEA's read_data does: .xlsx or .csv by its
 * extension (case ignored, see docs/differences.md), or by its content when
 * the name has no extension (detectFileFormat).
 */
export async function readDataFile(fileName: string, bytes: Uint8Array | ArrayBuffer, sheet = ''): Promise<DataTable> {
  return detectFileFormat(fileName, bytes) === 'xlsx' ? readXlsxData(bytes, sheet) : readCsvData(decodeText(bytes));
}

/**
 * A name as text: numbers as JavaScript spells them, as the rest of webDEA
 * keys DMUs and categories. An xlsx date or TRUE/FALSE cell used as a name
 * becomes text too, as Python prints it ("2026-01-02 00:00:00",
 * "2026-01-02 00:00:00.250000", "True").
 */
export function nameText(name: Name | boolean | Date): string {
  if (typeof name === 'string') return name;
  if (typeof name === 'boolean') return name ? 'True' : 'False';
  if (name instanceof Date) {
    if (Number.isNaN(name.getTime())) return String(name);
    // str(datetime): fractional seconds as six digits, only when not zero
    const ms = name.getUTCMilliseconds();
    return name.toISOString().slice(0, 19).replace('T', ' ') + (ms ? `.${String(ms * 1000).padStart(6, '0')}` : '');
  }
  return String(name);
}

/** Python's dict key equality for a cell: 1, 1.0 and True are the same key, 1 and '1' are not. */
function cellKey(cell: Cell): string {
  if (typeof cell === 'boolean') return `number:${cell ? 1 : 0}`;
  if (cell instanceof Date) return `date:${cell.getTime()}`;
  return `${typeof cell}:${String(cell)}`;
}

/** The data of a run, with the DMU names as the file has them (for the output files). */
export interface InputData {
  /** The values as in the file; null for an empty cell. */
  data: SourceData;
  /** DMU names in file order, with their type from the file. */
  dmuNames: Name[];
}

function describeValue(value: RawValue): string {
  if (value instanceof Date) return 'a date';
  return `<${String(value)}>`;
}

/**
 * pyDEA's convert_to_dictionary: every value becomes a number, or null for
 * an empty cell (a missing value, which the run handles as MISSING_VALUES
 * says). Text that is not a number stops the run; the message names the cell.
 * TRUE and FALSE cells are 1 and 0, as Python's float() makes them. Text
 * Python reads as a number (such as "nan" or "1e3") is that number.
 *
 * Duplicate DMU names stop the run with pyDEA's "Some DMUs have the same
 * name", and a category that appears twice in the header with a clearer
 * message than pyDEA's "'Pair (dmu_1, I1) is already recorded'".
 */
export function tableToData(table: DataTable): InputData {
  const categories = table.categories.map(nameText);
  table.rows.forEach((row) => {
    row.values.forEach((value, i) => {
      if (typeof value === 'number' || typeof value === 'boolean' || value === '') return;
      const category = i < categories.length ? `category <${categories[i]}>` : `column ${i + 1} after the DMU name`;
      const where = `DMU <${nameText(row.dmu)}> (row ${row.line}${table.sheet ? ` of sheet <${table.sheet}>` : ''})`;
      throw new DeaError(`${where} has ${describeValue(value)} for ${category}, which is not a number`);
    });
  });
  const seen = new Set<string>();
  for (const row of table.rows) {
    if (seen.has(row.key)) throw new DeaError('Some DMUs have the same name');
    seen.add(row.key);
  }
  const seenCategories = new Set<string>();
  for (const c of categories) {
    if (seenCategories.has(c)) throw new DeaError(`Some of the input data is not correct: Category <${c}> appears more than once in the data`);
    seenCategories.add(c);
  }
  return {
    data: {
      dmus: table.rows.map((row) => nameText(row.dmu)),
      categories,
      values: table.rows.map((row) => row.values.map((v) => (v === '' ? null : typeof v === 'boolean' ? (v ? 1 : 0) : (v as number)))),
    },
    dmuNames: table.rows.map((row) => row.dmu),
  };
}
