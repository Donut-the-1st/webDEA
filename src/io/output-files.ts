/**
 * Writing a solution file: xlsx (pyDEA's XlsxWorkbook) or csv (pyDEA's
 * TxtWriter, one file per sheet in a folder). The browser cannot write a
 * folder, so the csv files come in one zip file holding that folder.
 */
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import type { Row } from 'write-excel-file/universal-single-thread';
import { zipSync } from 'fflate';
import { DeaError, isPyFloat, pyFloat, pyStrip } from '../core/params.ts';
import type { Parameters } from '../core/params.ts';
import { formatFixed, roundSignificant } from '../core/pyformat.ts';
import { baseName } from './params-file.ts';
import { detectFileFormat, fileExtension, nameText } from './read-data.ts';
import { sheetCells } from './solution-sheets.ts';
import type { OutputSheet, OutputValue } from './solution-sheets.ts';
import { csvBytes } from './text.ts';

/**
 * The text of a cell, as pyDEA's csv writer and solution window write it
 * (dea_utils.format_data and write_name): a number with '%.6f', text as it
 * is, also when it reads as a number (a DMU named "001"). A DMU name that is
 * a number is written as its plain number (2019, not 2019.000000).
 */
export function formatCell(value: OutputValue, kind?: 'name'): string {
  if (typeof value === 'string') return value;
  return kind === 'name' ? nameText(value) : formatFixed(value);
}

/** The characters pyDEA's FORMULA_PREFIXES lists: text starting with one is a formula to a spreadsheet. */
const PYDEA_FORMULA_PREFIXES = ['=', '+', '-', '@', '\t', '\r'];

/**
 * pyDEA's SolutionTextWriter.format_field for a csv file: formatCell's
 * text; text that is not a number, longer than one character and starting
 * with a formula character gets a leading `'`; a field with a comma, a
 * double quote or a line break is quoted, with quotes doubled (RFC 4180).
 */
export function pyDeaCsvField(value: OutputValue, kind?: 'name'): string {
  let text = formatCell(value, kind);
  if (typeof value === 'string' && !isPyFloat(value) && text.length > 1 && PYDEA_FORMULA_PREFIXES.some((p) => text.startsWith(p))) {
    text = `'${text}`;
  }
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One csv field in the given style (see CsvStyle). */
export function formatCsvValue(value: OutputValue, safe = false, kind?: 'name'): string {
  // numbers, and text that reads as a number, can't be formulas: both styles write them alike
  return safe && typeof value === 'string' && !isPyFloat(value) ? safeCsvText(value) : pyDeaCsvField(value, kind);
}

/**
 * Characters that make a spreadsheet read a csv cell as a formula (OWASP's
 * list): `=`, `+`, `-`, `@`, tab and carriage return. Full-width forms are
 * included because some spreadsheets fold them to ASCII.
 */
const FORMULA_START = /^[\s\u3000]*[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/u;

/**
 * Text for a "safe" csv file: text that a spreadsheet would run as a formula
 * (such as a DMU named `=HYPERLINK(...)`) gets a leading `'`, so it is shown
 * as text, and a value with a comma, quote or line break is quoted as RFC
 * 4180 says, so it stays in one cell. Numbers are never changed. pyDEA's
 * format does the same, except that it misses a formula behind spaces or a
 * full-width character (docs/differences.md).
 */
export function safeCsvText(text: string): string {
  const neutral = isLikeFormula(text) ? `'${text}` : text;
  return /[",\r\n]/.test(neutral) ? `"${neutral.replace(/"/g, '""')}"` : neutral;
}

/** Whether safeCsvText puts a `'` before this text. */
export function isLikeFormula(text: string): boolean {
  // one character is not a formula: the Peers sheet writes '-' for a DMU that is not a peer (pyDEA 4d4cec2)
  return text.length > 1 && FORMULA_START.test(text);
}

/** Text without the `'` that safeCsvText and guardedText put before a formula. */
export function unguardedText(text: string): string {
  return text.length > 2 && text.startsWith("'") && FORMULA_START.test(text.replace(/^'+/, '')) ? text.slice(1) : text;
}

/** A number with a sign, as Excel reads it. It takes other numbers of Python, such as -inf and -1_000, for formulas. */
const isSignedNumber = (text: string): boolean => /^\s*[+-](\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i.test(text) && Number.isFinite(Number(text));

/**
 * Text to copy, with a `'` before a formula. Unlike safeCsvText it also puts
 * one before text that has such a `'` of its own, so that unguardedText gives
 * every text back.
 */
export function guardedText(text: string): string {
  return (isLikeFormula(text) && !isSignedNumber(text)) || unguardedText(text) !== text ? `'${text}` : text;
}

/**
 * How csv files are written: `pydea` is pyDEA's text (pyDeaCsvField);
 * `safe` also catches formulas pyDEA misses (safeCsvText).
 */
export type CsvStyle = 'pydea' | 'safe';

/**
 * pyDEA's SolutionTextWriter with ',' as the delimiter: each new row starts
 * with a newline (so the file starts with an empty line), skipped columns
 * get no padding, and a new row that starts after column 0 gets one leading
 * delimiter.
 */
export function sheetToCsv(sheet: OutputSheet, style: CsvStyle = 'pydea'): string {
  let text = '';
  let currentRow = -1;
  let currentColumn = -1;
  for (const [row, column, value, kind] of sheet.writes) {
    if (row !== currentRow) {
      text += '\n';
      if (currentColumn !== -1 && column !== 0) text += ',';
    } else text += ',';
    currentRow = row;
    currentColumn = column;
    text += formatCsvValue(value, style === 'safe', kind);
  }
  return text;
}

/** The most characters a cell of an xlsx file can have. openpyxl cuts longer text there, and Excel calls a file with more damaged. */
const LONGEST_CELL_TEXT = 32767;

/**
 * An xlsx workbook with the sheets, numbers as numbers. pyDEA writes it with
 * openpyxl, which keeps 16 significant digits of each number; so does webDEA,
 * so the two programs' files hold the same values.
 */
export async function sheetsToXlsx(sheets: readonly OutputSheet[]): Promise<Uint8Array> {
  const workbook = sheets.map((sheet) => {
    const cells = sheetCells(sheet);
    // loops, not Math.max(...keys): a sheet can have more rows than a call can take arguments
    let rowCount = 0;
    for (const r of cells.keys()) rowCount = Math.max(rowCount, r + 1);
    const data: Row[] = Array.from({ length: rowCount }, (_, r) => {
      const row = cells.get(r);
      if (!row) return [];
      let width = 0;
      for (const c of row.keys()) width = Math.max(width, c + 1);
      return Array.from({ length: width }, (_, c) => {
        const value = row.get(c);
        if (value === undefined) return null;
        if (typeof value === 'number') {
          // openpyxl writes numbers with '%.16g', and nan and inf as an empty
          // number cell (Excel has no such numbers)
          return Number.isFinite(value) ? { value: roundSignificant(value, 16), type: Number } : null;
        }
        return { value: value.slice(0, LONGEST_CELL_TEXT), type: String };
      });
    });
    return { data, sheet: sheet.name };
  });
  return new Uint8Array(await writeXlsxFile(workbook).toArrayBuffer());
}

/**
 * The csv files of a solution in a zip file: a folder named after the
 * output file holding `<sheet>.csv` for each sheet, as pyDEA's TxtWriter
 * writes them. Text is UTF-8 with a byte order mark and '\n' line ends.
 */
export function sheetsToCsvZip(sheets: readonly OutputSheet[], folder: string, style: CsvStyle = 'pydea'): Uint8Array {
  // the folder is one path part, so unzipping cannot write outside the chosen folder
  if (folder === '' || folder === '.' || folder === '..' || /[/\\]/.test(folder)) {
    throw new Error(`Not a folder name for the csv files: ${JSON.stringify(folder)}`);
  }
  const files: Record<string, Uint8Array> = {};
  for (const sheet of sheets) {
    let name = `${folder}/${sheet.name}.csv`;
    // pyDEA renames a clashing file with _1, _2, ... (change_to_unique_name_if_needed)
    for (let i = 1; name in files; i++) name = `${folder}/${sheet.name}_${i}.csv`;
    files[name] = csvBytes(sheetToCsv(sheet, style));
  }
  // a fixed time keeps the zip the same for the same results
  return zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
}

export type OutputFormat = 'xlsx' | 'csv';

export interface OutputFileName {
  format: OutputFormat;
  /** The name of the file to save: `<name>.xlsx`, or `<name>.zip` for csv. */
  fileName: string;
  /** For csv, the folder inside the zip file. */
  folder?: string;
}

/**
 * pyDEA's auto_name_if_needed and the format choice of its run routine:
 * when OUTPUT_FILE is empty or "auto" (case ignored), the name is
 * `<data file name without extension>_result` and the format is the one
 * asked for; otherwise OUTPUT_FILE's file name decides: .xlsx or .csv (case
 * ignored), or the format asked for when it has no extension. The browser saves to the user's downloads, so the folder
 * part of OUTPUT_FILE is ignored, and pyDEA's `_1`, `_2` suffixes for an
 * existing file are left to the browser. Pasted or typed data has no file:
 * the name is then `data_result`, not `_result` (docs/differences.md).
 */
export function outputFileName(params: Parameters, format: OutputFormat): OutputFileName {
  const output = params.OUTPUT_FILE;
  let name: string;
  if (output.toLowerCase() === 'auto' || pyStrip(output) === '') {
    const data = pyStrip(baseName(params.DATA_FILE)) === '' ? 'data' : baseName(params.DATA_FILE);
    const dot = data.lastIndexOf('.');
    const stem = dot > 0 && data.slice(0, dot).replace(/\./g, '') !== '' ? data.slice(0, dot) : data;
    name = `${stem}_result.${format}`;
  } else name = baseName(output);
  // pyDEA's detect_file_format: the extension (case ignored), or for a name
  // with no extension the format asked for (a download is always a new file)
  let chosen: OutputFormat;
  try {
    chosen = detectFileFormat(name, undefined, format);
  } catch (error) {
    if (error instanceof DeaError) throw new DeaError(`File ${output} has unsupported output format`);
    throw error;
  }
  // TxtWriter's folder is os.path.splitext(name)[0], which keeps leading
  // dots: ".csv" and "...csv" have no extension, so the folder is the whole
  // name (never "", "." or "..")
  const extension = fileExtension(name);
  const stem = extension ? name.slice(0, -extension.length) : name;
  // a name with no extension gets one, so the browser and the system know the file
  if (chosen === 'xlsx') return { format: 'xlsx', fileName: extension ? name : `${name}.xlsx` };
  return { format: 'csv', fileName: `${stem}.zip`, folder: stem };
}

export interface SolutionFile extends OutputFileName {
  bytes: Uint8Array;
}

/** The solution file for the sheets: xlsx, or a zip file of csv files. */
export async function solutionFile(
  sheets: readonly OutputSheet[],
  params: Parameters,
  format: OutputFormat,
  csvStyle: CsvStyle = 'pydea',
): Promise<SolutionFile> {
  const name = outputFileName(params, format);
  const bytes = name.format === 'xlsx' ? await sheetsToXlsx(sheets) : sheetsToCsvZip(sheets, name.folder!, csvStyle);
  return { ...name, bytes };
}
