/**
 * Saving the data table the user edited, as pyDEA's
 * save_data_to_file.save_data_to_xlsx does: a header row (the DMU column's
 * header, then the categories, each stripped), then one row per DMU. Values
 * Python's float() reads are written as numbers, anything else as text; an
 * unedited date or TRUE/FALSE cell keeps its type in xlsx. DMU
 * names stay as they are: pyDEA's xlsx turns a name such as 001 into 1
 * (docs/differences.md).
 *
 * xlsx: the data goes on the sheet named (pyDEA's "Data" for Save as, the
 * sheet it was loaded from for Save). Given the loaded workbook, its other
 * sheets are kept, as values (pyDEA opens it with data_only, which also
 * keeps only values). csv: one file. pyDEA writes it with its solution text
 * writer, so values get six decimals and text is not quoted; webDEA writes
 * numbers in full and quotes text where csv needs it (docs/differences.md).
 */
import readXlsxFile from 'read-excel-file/universal-single-thread';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import type { Row } from 'write-excel-file/universal-single-thread';
import { DeaError, pyFloat, pyStrip } from '../core/params.ts';
import { roundSignificant } from '../core/pyformat.ts';
import { detectFileFormat, fileExtension, nameText } from './read-data.ts';
import type { FileFormat } from './read-data.ts';
import { csvBytes } from './text.ts';

/** A cell of the edited table: its text, a number, or the date or TRUE/FALSE it was loaded as. */
export type TableValue = string | number | boolean | Date;

export interface DataTableToSave {
  /** The header row: the DMU column's header, then the categories. */
  header: readonly string[];
  /** One row per DMU: the name, then the values. */
  rows: readonly (readonly TableValue[])[];
}

/** Python's float(value) if it reads as a number, else the value (pyDEA's try float(coeff)). */
function asNumberIfPossible(value: TableValue): TableValue {
  if (typeof value !== 'string') return value;
  try {
    return pyFloat(value);
  } catch (error) {
    if (error instanceof DeaError) return value;
    throw error;
  }
}

/** Python's repr(float): the shortest text that reads back as the same number. */
function numberText(value: number): string {
  if (Number.isNaN(value)) return 'nan';
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf';
  return String(value);
}

/** A row as it is written: the DMU name as it is, values as numbers where they read as one. */
const cellsToWrite = (row: readonly TableValue[]): TableValue[] => row.map((v, c) => (c === 0 ? v : asNumberIfPossible(v)));

/** One csv field, quoted as Python's csv module does when it must be (a comma, quote or line break). */
function csvField(v: TableValue): string {
  if (typeof v === 'number') return numberText(v);
  // csv has no cell types: the text the table shows
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof Date) return nameText(v);
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** The table as csv text, which pyDEA and webDEA read back unchanged. */
export function dataToCsv(table: DataTableToSave): string {
  const lines = [table.header.map((h) => csvField(pyStrip(h))), ...table.rows.map((row) => cellsToWrite(row).map(csvField))];
  return lines.map((cells) => cells.join(',')).join('\n') + '\n';
}

type SheetCell = Row[number];

function xlsxCell(value: string | number | boolean | Date | null): SheetCell {
  if (value === null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? { value: roundSignificant(value, 16), type: Number } : null;
  if (typeof value === 'boolean') return { value, type: Boolean };
  if (value instanceof Date) return { value, type: Date, format: 'yyyy-mm-dd hh:mm:ss' };
  return { value, type: String };
}

/**
 * The table as an xlsx workbook with the data on `sheet`. With `existing`
 * (the workbook the data came from), its other sheets are kept as values,
 * in their order, and the data replaces the sheet of that name or is added
 * after them.
 */
export async function dataToXlsx(table: DataTableToSave, sheet: string, existing?: Uint8Array): Promise<Uint8Array> {
  if (!sheet) throw new DeaError('Sheet name is not specified');
  const data: Row[] = [
    table.header.map((h) => xlsxCell(pyStrip(h))),
    ...table.rows.map((row) => cellsToWrite(row).map(xlsxCell)),
  ];
  const sheets: { sheet: string; data: Row[] }[] = [];
  if (existing) {
    let old: { sheet: string; data: (string | number | boolean | Date | null)[][] }[];
    try {
      old = await readXlsxFile(existing);
    } catch (error) {
      throw new DeaError(`The file cannot be read as an xlsx workbook: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const s of old) sheets.push({ sheet: s.sheet, data: s.sheet === sheet ? data : s.data.map((row) => row.map(xlsxCell)) });
  }
  if (!sheets.some((s) => s.sheet === sheet)) sheets.push({ sheet, data });
  return new Uint8Array(await writeXlsxFile(sheets).toArrayBuffer());
}

/**
 * The bytes of the saved data file, in the format pyDEA's save_data_to_xlsx
 * chooses (detectFileFormat): by the extension, .xlsx or .csv, case ignored;
 * with no extension, the format of the file it replaces (`existing`), else
 * xlsx.
 */
export async function dataFileBytes(fileName: string, table: DataTableToSave, sheet = 'Data', existing?: Uint8Array): Promise<Uint8Array> {
  let format: FileFormat;
  try {
    format = detectFileFormat(fileName, fileExtension(fileName) ? undefined : existing, 'xlsx');
  } catch (error) {
    if (error instanceof DeaError) throw new DeaError(`File ${fileName} has unsupported output format`);
    throw error;
  }
  return format === 'xlsx' ? dataToXlsx(table, sheet, existing) : csvBytes(dataToCsv(table));
}
