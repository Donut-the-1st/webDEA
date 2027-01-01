/**
 * Reading DEA data from xlsx and csv files, as pyDEA's read_data does
 * (pyDEA/core/data_processing/read_data.py), and turning it into the data a
 * run uses, as its convert_to_dictionary does.
 *
 * A cell with only spaces, or with an xlsx error, is empty. The first
 * non-empty row holds the categories, unless the caller gives the row of the
 * headings; a first row that looks like a title is reported (findTitle). The
 * DMU names are in the column dmuColumnOf finds; its heading, if any, names
 * that column and is not a category, nor is a heading left of it. A column
 * right of the names with values but no heading is read too, with an empty
 * category, but a run doesn't use it. A later row is read if it has a name or
 * a value in some column.
 */
import readXlsxFile, { readSheet, SheetNotFoundError } from 'read-excel-file/universal-single-thread';
import { DeaError, isPyFloat, pyFloat, pyStrip } from '../core/params.ts';
import { shownText } from '../core/bad-cells.ts';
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
  /** The headings of the value columns, '' for a column that has values but no heading. */
  categories: Name[];
  /** Each category's column in the file or sheet (1 for the first). */
  columns: number[];
  /** The header of the DMU column, or null if there is none. */
  dmuColumnName: Name | null;
  rows: DataRow[];
  /** The sheet the data was read from ('' for csv). */
  sheet: string;
  /** The csv delimiter (',' or ';'); undefined for xlsx. */
  delimiter?: ',' | ';';
  /**
   * The value to ask about when a semicolon file doesn't show its decimal
   * mark and none was given. The values that depend on the mark are then
   * left as text, and the table must not be used: read the file again with
   * the answer.
   */
  decimalQuestion?: string;
  /** Set if the first row looks like a title above the headings; not set when the heading row was given. */
  titleGuess?: TitleGuess;
}

/** A first row that looks like a title, not like headings (pyDEA's TitleGuess). */
export interface TitleGuess {
  /** The title as it is shown: on one line, and cut short if long. */
  title: string;
  /** The title's row in the file or sheet (1 for the first). */
  titleRow: number;
  /** The row that would be the headings. */
  headingRow: number;
  /** The cells of that row that have something in them. */
  headings: string[];
}

export type DecimalMark = ',' | '.';

/** Converts stripped text to a number if it is one (Python float()), else returns it. */
type ToValue = (text: string) => number | string;

/**
 * Whether a cell has something in it (pyDEA's is_filled). read-excel-file
 * returns error cells (#DIV/0! and so on) as null, which pyDEA treats as
 * empty too.
 */
function isFilled(cell: Cell | undefined): cell is string | number | boolean | Date {
  return cell !== null && cell !== undefined && (typeof cell !== 'string' || pyStrip(cell) !== '');
}

/**
 * Numbers with thousands marks, by the decimal mark: groups of three after
 * one to three digits, the first of them not 0 (0.123 is not 123). A number
 * with an exponent has none.
 */
const GROUPED: Record<DecimalMark, RegExp> = {
  ',': /^[+-]?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d*)?$/,
  '.': /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?$/,
};

/** Zero written like one group of thousands, such as 0.000: it is 0 whichever the mark. */
const GROUPED_ZERO = /^[+-]?0{1,3}[.,]000$/;

/**
 * The number a value of a semicolon file is when `mark` is its decimal mark
 * and the other of ',' and '.' groups thousands, else the text as it is.
 */
export function readNumber(text: string, mark: DecimalMark): number | string {
  if (GROUPED_ZERO.test(text)) return pyFloat(text.replace(',', '.'));
  const group = mark === ',' ? '.' : ',';
  let plain = text;
  if (GROUPED[mark].test(text)) plain = text.replaceAll(group, '');
  else if (text.includes(group)) return text;
  const value = pyFloatOrText(plain.replace(mark, '.'));
  return typeof value === 'number' ? value : text;
}

/** Whether a value is a number under one mark or both, and not the same under each. */
function dependsOnMark(text: string): boolean {
  return !Object.is(readNumber(text, ','), readNumber(text, '.'));
}

/** Whether a value is a number under both marks, but not the same number (1.234). */
function isUnclear(text: string): boolean {
  return dependsOnMark(text) && typeof readNumber(text, ',') === 'number' && typeof readNumber(text, '.') === 'number';
}

/**
 * The decimal mark the values of a semicolon file show: 'ask' if they don't
 * settle it or show both, null if no value depends on it.
 */
export function decimalMark(values: readonly string[]): DecimalMark | 'ask' | null {
  const shows = (mark: DecimalMark, other: DecimalMark) =>
    values.some((text) => typeof readNumber(text, mark) === 'number' && typeof readNumber(text, other) === 'string');
  const comma = shows(',', '.');
  const point = shows('.', ',');
  if (comma !== point) return comma ? ',' : '.';
  return comma || values.some(isUnclear) ? 'ask' : null;
}

/**
 * The values of a semicolon file. Without a mark, the values that depend on
 * it stay text. A value that doesn't fit the mark but that the table (which
 * reads with a point) would take for a number, such as 12.34 beside decimal
 * commas, gets a "?" so that it stays bad there and in a saved file.
 */
function semicolonValue(mark: DecimalMark | undefined): ToValue {
  return (text) => {
    if (mark === undefined) return dependsOnMark(text) ? text : readNumber(text, '.');
    return valueAsRead(text, mark);
  };
}

/** A value read with this decimal mark, see semicolonValue. */
export function valueAsRead(text: string, mark: DecimalMark): number | string {
  const value = readNumber(text, mark);
  return typeof value === 'string' && isPyFloat(value) ? `${value}?` : value;
}

/** The value to ask about when values don't settle their decimal mark: one that is a number under both marks, if there is one. */
export function valueToAskAbout(values: readonly string[]): string | undefined {
  return values.find(isUnclear) ?? values.find(dependsOnMark);
}

function pyFloatOrText(text: string): number | string {
  try {
    return pyFloat(text);
  } catch (error) {
    if (error instanceof DeaError) return text;
    throw error;
  }
}

/** The index of the first filled cell of a row, -1 if it has none. */
function firstFilled(row: Cell[]): number {
  return row.findIndex((cell) => isFilled(cell));
}

/**
 * The column of the DMU names (pyDEA's find_dmu_col): the leftmost column
 * with anything in it, not counting a cell that is alone in its row, such as
 * a note beside the table. If no row has two filled cells, every cell counts.
 * -1 if every cell is empty.
 */
function dmuColumnOf(grid: Cell[][]): number {
  let ofAll = Infinity;
  let ofTables = Infinity;
  for (const row of grid) {
    const first = firstFilled(row);
    if (first < 0) continue;
    ofAll = Math.min(ofAll, first);
    if (row.some((cell, column) => column > first && isFilled(cell))) ofTables = Math.min(ofTables, first);
  }
  const column = ofTables < Infinity ? ofTables : ofAll;
  return column < Infinity ? column : -1;
}

/** The indexes of the filled cells of a row. */
function filledColumns(row: Cell[]): number[] {
  return row.flatMap((cell, column) => (isFilled(cell) ? [column] : []));
}

/** A heading or DMU name cell that is filled: stripped text, a number, or other cells as text. */
function cellName(cell: string | number | boolean | Date): Name {
  if (typeof cell === 'string') return pyStrip(cell);
  return typeof cell === 'number' ? cell : nameText(cell);
}

/**
 * pyDEA's find_title: a title is suspected when the first non-empty row has
 * one filled cell and a later row has at least three. The first row below it
 * with at least two filled cells is offered as the headings.
 */
export function findTitle(grid: Cell[][]): TitleGuess | undefined {
  const rows = grid.flatMap((row, index) => {
    const filled = filledColumns(row);
    return filled.length ? [{ cells: filled.map((column) => cellName(row[column]!)), line: index + 1 }] : [];
  });
  const title = rows[0];
  if (!title || title.cells.length !== 1 || !rows.some((row) => row.cells.length >= 3)) return undefined;
  const headings = rows.find((row) => row.cells.length >= 2)!;
  // a date at midnight is a date without a time
  const value = title.cells[0]!;
  const date = grid[title.line - 1]!.some((cell) => cell instanceof Date) ? nameText(value).replace(/ 00:00:00$/, '') : value;
  return { title: shownText(nameText(date)), titleRow: title.line, headingRow: headings.line, headings: headings.cells.map(nameText) };
}

/** The rows from `headingRow` on: those above it are left empty, so that every row keeps its number. */
function fromRow(grid: Cell[][], headingRow: number): Cell[][] {
  return grid.map((row, index) => (index < headingRow - 1 ? [] : row));
}

/** The title of a table read without a given heading row, as the property it adds to the table. */
function titleOf(grid: Cell[][], headingRow: number | undefined): { titleGuess?: TitleGuess } {
  const titleGuess = headingRow === undefined ? findTitle(grid) : undefined;
  return titleGuess ? { titleGuess } : {};
}

/** pyDEA's read_data_table on rows of cells. */
function readRows(grid: Cell[][], toValue: ToValue): Omit<DataTable, 'sheet'> {
  /** The category of each column that is read, '' where it has no heading. */
  const headings = new Map<number, Name>();
  let headerFound = false;
  let dmuColumnName: Name | null = null;
  const dmuColumn = dmuColumnOf(grid);
  const dataRows: { row: Cell[]; line: number; filled: number[] }[] = [];
  grid.forEach((row, index) => {
    const filled = filledColumns(row);
    if (!filled.length) return;
    if (headerFound) {
      dataRows.push({ row, line: index + 1, filled });
      return;
    }
    headerFound = true;
    for (const column of filled) {
      if (column === dmuColumn) dmuColumnName = cellName(row[column]!);
      // a heading left of the names, alone in its row as a title is, is not a
      // category: values are only read right of the names
      else if (column > dmuColumn) headings.set(column, cellName(row[column]!));
    }
  });
  // columns right of the names without a heading that have a value beside other cells
  for (const { filled } of dataRows) {
    if (filled.length < 2) continue;
    for (const column of filled) if (column > dmuColumn && !headings.has(column)) headings.set(column, '');
  }
  const columns = [...headings.keys()].sort((a, b) => a - b);
  const rows: DataRow[] = [];
  for (const { row, line, filled } of dataRows) {
    const first = filled[0]!;
    // a note beside the table
    if (filled.length === 1 && first > dmuColumn && !headings.has(first)) continue;
    // left of the DMU column there can only be a cell that is alone in its
    // row (see dmuColumnOf): it is taken as the name
    const nameColumn = Math.min(dmuColumn, first);
    const nameCell = row[nameColumn];
    const dmu = isFilled(nameCell) ? cellName(nameCell) : '';
    const key = isFilled(nameCell) && typeof nameCell !== 'string' ? cellKey(nameCell) : `string:${dmu}`;
    const values: RawValue[] = columns
      .filter((column) => column !== nameColumn && column < row.length)
      .map((column) => {
        const cell = row[column];
        if (!isFilled(cell)) return '';
        return typeof cell === 'string' ? toValue(pyStrip(cell)) : cell;
      });
    if (dmu === '' && values.every((value) => value === '')) continue;
    rows.push({ dmu, values, line, key });
  }
  return { categories: columns.map((column) => headings.get(column)!), columns: columns.map((column) => column + 1), dmuColumnName, rows };
}

/** The letter a spreadsheet gives a column: A for 1, AA for 27. */
export function columnLetter(n: number): string {
  let letters = '';
  for (let rest = n; rest > 0; rest = Math.floor((rest - 1) / 26)) letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters;
  return letters;
}

/** What pyDEA's window says of a column that has values but no heading. */
export const blankHeadingMessage = (letter: string): string => `Column ${letter} has values but no heading. Type a heading to use it.`;

/** pyDEA's describe_blank_headings: one message for each column that has values but no heading. */
export function describeBlankHeadings(table: DataTable): string[] {
  return table.categories.flatMap((category, i) => (category === '' ? [blankHeadingMessage(columnLetter(table.columns[i]!))] : []));
}

/** What a message about a title says after the row, by where the cells are from. */
const ROWS_OF = { file: '', paste: ' of the pasted cells' };

/** pyDEA's describe_title, as its window asks it. */
export function describeTitle({ title, titleRow, headingRow, headings }: TitleGuess, source: keyof typeof ROWS_OF = 'file'): string {
  return `Row ${titleRow}${ROWS_OF[source]} looks like a title: ${title}. Use row ${headingRow} as the headings? Row ${headingRow} has: ${headings.join(', ')}.`;
}

/** pyDEA's describe_left_out_rows: what was left out when the headings below a title were used. */
export function describeLeftOutRows({ titleRow, headingRow }: TitleGuess, source: keyof typeof ROWS_OF = 'file'): string {
  const last = headingRow - 1;
  return last === titleRow
    ? `Row ${last}${ROWS_OF[source]}, above the headings, was left out. Saved data will not include it.`
    : `Rows ${titleRow} to ${last}${ROWS_OF[source]}, above the headings, were left out. Saved data will not include them.`;
}

/** A semicolon file's table, with decimal commas or points (docs/differences.md). */
function readSemicolonRows(grid: Cell[][], mark: DecimalMark | undefined): Omit<DataTable, 'sheet'> {
  // the cells that could be values, as text: a csv file has no other cells
  const texts = readRows(grid, (text) => text).rows.flatMap((row) => row.values as string[]);
  const found = mark ?? decimalMark(texts);
  const table = readRows(grid, semicolonValue(found === ',' || found === '.' ? found : undefined));
  if (found !== 'ask') return table;
  return { ...table, decimalQuestion: valueToAskAbout(texts)! };
}

/** A row, read with ',' as the delimiter, that shows the file is delimited by ';': one cell, with semicolons and no commas. */
const isSemicolonRow = (row: string[] | undefined): boolean => row !== undefined && row.length === 1 && row[0]!.includes(';');

/** Whether a row has something in it, to choose the delimiter by. */
const hasText = (row: string[]): boolean => row.some((cell) => cell !== '');

/**
 * The delimiter of a csv file, from its rows read with each. It is chosen
 * from the whole file, so that it stays the same when the file is read again
 * with the heading row or the decimal mark.
 *
 * It is ';' if the first non-empty row has semicolons and no commas, unless
 * that row has only one semicolon and, read with commas, the headings below it
 * and the rows before them have none: a comma file with a semicolon in its
 * title. It is also ';' for a semicolon file whose title has no semicolon, or
 * has commas and ends in ';'.
 */
function delimiterOf(commas: string[][], semicolons: () => string[][]): ',' | ';' {
  const first = commas.find(hasText);
  const commaTitle = findTitle(commas);
  if (isSemicolonRow(first)) {
    if (!commaTitle || first![0]!.split(';').length > 2) return ';';
    const belowTitle = commas.slice(commaTitle.titleRow, commaTitle.headingRow);
    return belowTitle.some((row) => row.some((cell) => cell.includes(';'))) ? ';' : ',';
  }
  // a title of a semicolon file typed without its semicolons, or with a
  // comma and padded with them ("Banks, 2025;;")
  if (!first || (first.length > 1 && !first.at(-1)!.endsWith(';'))) return ',';
  // a comma file with a title: its headings have no semicolon
  if (commaTitle && !commas[commaTitle.headingRow - 1]!.some((cell) => cell.includes(';'))) return ',';
  const title = findTitle(semicolons());
  return title && isSemicolonRow(commas[title.headingRow - 1]) ? ';' : ',';
}

/**
 * Reads csv text. A semicolon file (delimiterOf) is read with ';' as the
 * delimiter, and with the decimal mark given or the one its values show
 * (docs/differences.md); any other file is read as pyDEA reads it. With
 * `headingRow`, the rows above it are ignored.
 */
export function readCsvData(text: string, mark?: DecimalMark, headingRow?: number): DataTable {
  const commas = readPythonCsv(text, ',');
  const delimiter = delimiterOf(commas, () => readPythonCsv(text, ';'));
  const rows = delimiter === ',' ? commas : readPythonCsv(text, ';');
  const grid = fromRow(rows, headingRow ?? 1);
  const table = delimiter === ',' ? readRows(grid, pyFloatOrText) : readSemicolonRows(grid, mark);
  return { ...table, sheet: '', delimiter, ...titleOf(rows, headingRow) };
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
export async function readXlsxData(bytes: Uint8Array | ArrayBuffer, sheet = '', headingRow?: number): Promise<DataTable> {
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
  const cells: Cell[][] = data.map((row, r) =>
    row.map((cell, c) => {
      // XML reads CR LF as a line feed, as openpyxl does; read-excel-file keeps both
      if (typeof cell === 'string') return cell.replace(/\r\n/g, '\n');
      if (cell === null || typeof cell !== 'object' || cell instanceof Date) return cell;
      const value = xlsxNumber(cell.text);
      if (!/[.eE]/.test(cell.text) && !Number.isSafeInteger(value)) largeIntegers.set(`${r},${c}`, cell.text);
      return value;
    }),
  );
  const grid = fromRow(cells, headingRow ?? 1);
  const table = readRows(grid, pyFloatOrText);
  if (largeIntegers.size) checkNameIntegers(grid, table, name, largeIntegers);
  return { ...table, sheet: name, ...titleOf(cells, headingRow) };
}

/**
 * openpyxl reads a whole number cell as a Python int, which keeps every
 * digit; a JavaScript number does not above 2^53, so two such DMU names
 * could become one. Such a number is fine as a value (pyDEA turns values
 * into floats too) but is refused as a DMU or category name
 * (docs/differences.md).
 */
function checkNameIntegers(grid: Cell[][], table: Omit<DataTable, 'sheet'>, sheet: string, largeIntegers: Map<string, string>): void {
  const refuse = (what: string, r: number, c: number) => {
    const text = largeIntegers.get(`${r},${c}`);
    if (text === undefined) return;
    throw new DeaError(
      `The ${what} in row ${r + 1} of sheet <${sheet}> is the whole number ${text}, which is too large to keep exactly. Store it as text`,
    );
  };
  const header = grid.findIndex((row) => firstFilled(row) >= 0);
  if (header >= 0) grid[header]!.forEach((cell, c) => refuse('header', header, c));
  for (const row of table.rows) {
    // a row's name is in its first filled cell, if it has a name
    const r = row.line - 1;
    if (row.dmu !== '') refuse('DMU name', r, firstFilled(grid[r]!));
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
 * the name has no extension (detectFileFormat). `mark` is the decimal mark
 * of a semicolon file, if the user has said. With `headingRow` (the row below
 * a title), that row holds the categories and the rows above are ignored.
 */
export async function readDataFile(
  fileName: string,
  bytes: Uint8Array | ArrayBuffer,
  sheet = '',
  mark?: DecimalMark,
  headingRow?: number,
): Promise<DataTable> {
  return detectFileFormat(fileName, bytes) === 'xlsx' ? readXlsxData(bytes, sheet, headingRow) : readCsvData(decodeText(bytes), mark, headingRow);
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

export { describeBadCells, shownText } from '../core/bad-cells.ts';

function describeValue(value: RawValue): string {
  if (value instanceof Date) return 'a date';
  return `<${String(value)}>`;
}

/** At most three row numbers or names in words: "5, 9 and 12", or "5, 9, 12 and 4 more". */
export function shortList(items: readonly (number | string)[]): string {
  const shown = items.slice(0, 3).map(String);
  if (items.length > 3) shown.push(`${items.length - 3} more`);
  return shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/**
 * pyDEA's describe_name_problems: the DMUs without a name and the names used
 * more than once, or null if every DMU has its own name. Names are compared
 * as they are given; `rows` holds the row of each DMU as the user sees it.
 */
export function describeNameProblems(names: readonly string[], rows: readonly number[]): string | null {
  const unnamed: number[] = [];
  const rowsByName = new Map<string, number[]>();
  names.forEach((name, d) => {
    if (pyStrip(name) === '') unnamed.push(rows[d]!);
    else if (rowsByName.has(name)) rowsByName.get(name)!.push(rows[d]!);
    else rowsByName.set(name, [rows[d]!]);
  });
  const problems: string[] = [];
  if (unnamed.length) problems.push(`${unnamed.length === 1 ? 'Row' : 'Rows'} ${shortList(unnamed)} ${unnamed.length === 1 ? 'has' : 'have'} no DMU name.`);
  const repeated = [...rowsByName]
    .filter(([, of]) => of.length > 1)
    .map(([name, of]) => `DMU <${name}> appears more than once, in rows ${shortList(of)}`);
  if (repeated.length > 3) repeated.splice(3, repeated.length, `and ${repeated.length - 3} more`);
  if (repeated.length) problems.push(`${repeated.join('; ')}.`);
  return problems.length ? problems.join(' ') : null;
}

/**
 * Names that differ as text but are one key of pyDEA's dictionary (TRUE and
 * the number 1): its message, or null. `keys` holds DataRow.key of each DMU.
 */
export function describeSameKeys(keys: readonly string[]): string | null {
  return new Set(keys).size < keys.length ? 'Some DMUs have the same name' : null;
}

/**
 * pyDEA's convert_to_dictionary: every value becomes a number, or null for
 * an empty cell (a missing value, which the run handles as MISSING_VALUES
 * says). Text that is not a number stops the run; the message names the cell.
 * TRUE and FALSE cells are 1 and 0, as Python's float() makes them. Text
 * Python reads as a number (such as "nan" or "1e3") is that number.
 *
 * Columns without a heading are left out, and so are the rows that then have
 * neither a name nor a value. DMUs without a name or with a repeated name
 * stop the run first, with the file's rows (describeNameProblems), and a
 * category that appears twice in the header with a clearer message than
 * pyDEA's "'Pair (dmu_1, I1) is already recorded'".
 */
export function tableToData(table: DataTable): InputData {
  const headed = table.categories.flatMap((category, i) => (category === '' ? [] : [i]));
  const categories = headed.map((i) => nameText(table.categories[i]!));
  const rows = table.rows
    // a short row stays short: the values it doesn't have are missing
    .map((row) => ({ ...row, values: headed.filter((i) => i < row.values.length).map((i) => row.values[i]!) }))
    .filter((row) => row.dmu !== '' || row.values.some((value) => value !== ''));
  const problems = describeNameProblems(
    rows.map((row) => nameText(row.dmu)),
    rows.map((row) => row.line),
  );
  if (problems) throw new DeaError(problems);
  rows.forEach((row) => {
    row.values.forEach((value, i) => {
      if (typeof value === 'number' || typeof value === 'boolean' || value === '') return;
      const where = `DMU <${nameText(row.dmu)}> (row ${row.line}${table.sheet ? ` of sheet <${table.sheet}>` : ''})`;
      throw new DeaError(`${where} has ${describeValue(value)} for category <${categories[i]}>, which is not a number`);
    });
  });
  const sameKeys = describeSameKeys(rows.map((row) => row.key));
  if (sameKeys) throw new DeaError(sameKeys);
  const seenCategories = new Set<string>();
  for (const c of categories) {
    if (seenCategories.has(c)) throw new DeaError(`Some of the input data is not correct: Category <${c}> appears more than once in the data`);
    seenCategories.add(c);
  }
  return {
    data: {
      dmus: rows.map((row) => nameText(row.dmu)),
      categories,
      values: rows.map((row) => row.values.map((v) => (v === '' ? null : typeof v === 'boolean' ? (v ? 1 : 0) : (v as number)))),
    },
    dmuNames: rows.map((row) => row.dmu),
  };
}
