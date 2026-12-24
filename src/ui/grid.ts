/**
 * The data table the page edits, as pyDEA's GUI table holds it
 * (gui_modules/table_gui.py): a header row (the DMU column's header, then
 * the categories) and one row per DMU of cell texts. No DOM, so it is tested
 * in Node.
 *
 * pyDEA's rules: a data cell is valid if Python's float() reads it and it is
 * not negative; 0 is valid but highlighted. A column can be an input or
 * output only if its header is a valid category name, it has at least one
 * valid value and no invalid one. Empty cells are missing values, which the
 * run handles as MISSING_VALUES says. Columns that can't are left out of the
 * run.
 */
import { categoryNameProblem, pyFloat, pyStrip } from '../core/params.ts';
import { DeaError } from '../core/params.ts';
import type { DeaData } from '../core/data.ts';
import { describeNameProblems, describeSameKeys, nameText } from '../io/read-data.ts';
import type { DataTable, InputData, Name } from '../io/read-data.ts';
import type { DataTableToSave } from '../io/data-file.ts';

export interface GridRow {
  /** The DMU name as shown. */
  name: string;
  /** The name as the file had it (a number stays a number in the output), while `name` is still its text. */
  original?: Name;
  /** For a name from a number or TRUE/FALSE cell: what pyDEA's dictionary takes it for (DataRow.key), until it is typed again. */
  key?: string;
  /** Cell texts by column; missing cells are empty. */
  values: string[];
}

export interface Grid {
  dmuHeader: string;
  categories: string[];
  rows: GridRow[];
}

/** pyDEA's is_valid_coeff, plus an empty cell. */
export type CellKind = 'valid' | 'zero' | 'invalid' | 'empty';

export function emptyGrid(rows = 0, columns = 0): Grid {
  return {
    dmuHeader: '',
    categories: Array.from({ length: columns }, () => ''),
    rows: Array.from({ length: rows }, () => ({ name: '', values: [] })),
  };
}

/** Number text that reads back as the same double (Python's repr). */
export function numberText(value: number): string {
  if (Number.isNaN(value)) return 'nan';
  if (!Number.isFinite(value)) return value > 0 ? 'inf' : '-inf';
  return String(value);
}

export function cellKind(text: string): CellKind {
  if (text.trim() === '') return 'empty';
  let value: number;
  try {
    value = pyFloat(text);
  } catch (error) {
    if (error instanceof DeaError) return 'invalid';
    throw error;
  }
  // Python: nan < 0 and nan == 0 are both false, so nan is "valid" (the run then refuses it)
  if (value < 0) return 'invalid';
  if (value === 0) return 'zero';
  return 'valid';
}

export function cell(grid: Grid, row: number, column: number): string {
  return grid.rows[row]?.values[column] ?? '';
}

/** Rows that hold anything: a name or a value. Empty rows are not DMUs. */
export function isDataRow(row: GridRow): boolean {
  return row.name.trim() !== '' || row.values.some((v) => v.trim() !== '');
}

export function dataRowIndices(grid: Grid): number[] {
  return grid.rows.flatMap((row, i) => (isDataRow(row) ? [i] : []));
}

/** The number of a row as messages and labels give it: the headings are row 1, as in pyDEA's window. */
export function tableRow(index: number): number {
  return index + 2;
}

/** A DMU that has values but no name: its name cell is marked, and a run stops. */
export function isUnnamed(row: GridRow): boolean {
  return row.name.trim() === '' && isDataRow(row);
}

/** The category names as pyDEA's GUI checks them (stripped). */
function headerNames(grid: Grid): string[] {
  return grid.categories.map(pyStrip);
}

/** Why a column's header is not a valid category, or null. */
export function headerProblem(grid: Grid, column: number): string | null {
  const names = headerNames(grid);
  return categoryNameProblem(names[column]!, column, names);
}

/**
 * Why a column can't be an input or output (pyDEA's
 * change_state_based_on_data), or null if it can.
 */
export function columnProblem(grid: Grid, column: number): string | null {
  const header = headerProblem(grid, column);
  if (header) return header;
  const rows = dataRowIndices(grid);
  if (!rows.length) return 'The column has no data';
  let empty = 0;
  let invalid = 0;
  for (const r of rows) {
    const kind = cellKind(cell(grid, r, column));
    if (kind === 'empty') empty++;
    else if (kind === 'invalid') invalid++;
  }
  if (invalid) return `The column has ${invalid} ${invalid === 1 ? 'value that is' : 'values that are'} negative or not a number`;
  return empty === rows.length ? 'The column has no data' : null;
}

/** The categories a run can use, in column order (pyDEA's construct_categories). */
export function usableCategories(grid: Grid): string[] {
  const names = headerNames(grid);
  return names.filter((_, c) => columnProblem(grid, c) === null);
}

export function gridFromTable(table: DataTable): Grid {
  const text = (v: unknown) =>
    typeof v === 'number' ? numberText(v) : typeof v === 'boolean' ? (v ? '1' : '0') : v instanceof Date ? v.toISOString() : String(v);
  return {
    dmuHeader: table.dmuColumnName === null ? '' : nameText(table.dmuColumnName),
    categories: table.categories.map((c) => nameText(c)),
    rows: table.rows.map((row) => {
      const r: GridRow = { name: nameText(row.dmu), values: row.values.map(text) };
      if (typeof row.dmu === 'number') r.original = row.dmu;
      if (row.key !== `string:${r.name}`) r.key = row.key;
      return r;
    }),
  };
}

export function gridFromDeaData(data: DeaData): Grid {
  return {
    dmuHeader: '',
    categories: [...data.categories],
    rows: data.dmus.map((name, d) => ({ name, values: data.values[d]!.map(numberText) })),
  };
}

/**
 * The data a run is given: the usable columns of the data rows, null for an
 * empty cell, and the DMU names as the file had them.
 */
export function gridToInput(grid: Grid): InputData {
  const names = headerNames(grid);
  const columns = names.flatMap((_, c) => (columnProblem(grid, c) === null ? [c] : []));
  const rows = dataRowIndices(grid).map((r) => grid.rows[r]!);
  const value = (text: string) => (cellKind(text) === 'empty' ? null : pyFloat(text));
  return {
    data: {
      dmus: rows.map((row) => row.name.trim()),
      categories: columns.map((c) => names[c]!),
      values: rows.map((row) => columns.map((c) => value(row.values[c] ?? ''))),
    },
    dmuNames: rows.map((row) => (row.original !== undefined && nameText(row.original) === row.name.trim() ? row.original : row.name.trim())),
  };
}

/** The table to save (pyDEA's save_data_to_xlsx): every column, the data rows. */
export function gridToSave(grid: Grid): DataTableToSave {
  return {
    header: [grid.dmuHeader, ...grid.categories],
    rows: dataRowIndices(grid).map((r) => {
      const row = grid.rows[r]!;
      const name = row.original !== undefined && nameText(row.original) === row.name ? row.original : row.name;
      return [name, ...grid.categories.map((_, c) => row.values[c] ?? '')];
    }),
  };
}

/** Why the DMU names stop a run, with the table's rows, or null. */
export function nameProblems(grid: Grid): string | null {
  const rows = dataRowIndices(grid);
  const names = rows.map((r) => grid.rows[r]!.name.trim());
  return describeNameProblems(names, rows.map(tableRow)) ?? describeSameKeys(rows.map((r, d) => grid.rows[r]!.key ?? `string:${names[d]}`));
}

/** What setCell changed besides the cell: names pyDEA's GUI fills in. */
export interface CellEdit {
  namedRow?: string;
  namedColumn?: string;
}

/**
 * Sets a data cell. As pyDEA's DefaultCategoriesAndDMUModifier does, typing
 * a value into a row without a DMU name names it DMU<n>, and into a column
 * without a header names it Category<n> (n counts from 1).
 */
export function setCell(grid: Grid, row: number, column: number, text: string): CellEdit {
  while (grid.rows.length <= row) grid.rows.push({ name: '', values: [] });
  while (grid.categories.length <= column) grid.categories.push('');
  const target = grid.rows[row]!;
  while (target.values.length <= column) target.values.push('');
  target.values[column] = text;
  const edit: CellEdit = {};
  if (text.trim() !== '') {
    if (target.name.trim() === '') {
      target.name = `DMU${row + 1}`;
      delete target.original;
      edit.namedRow = target.name;
    }
    if (grid.categories[column]!.trim() === '') {
      let name = `Category${column + 1}`;
      // pyDEA's name could clash with an existing one; make it unique
      for (let i = 2; grid.categories.includes(name); i++) name = `Category${column + 1}_${i}`;
      grid.categories[column] = name;
      edit.namedColumn = name;
    }
  }
  return edit;
}

export function setName(grid: Grid, row: number, name: string): void {
  while (grid.rows.length <= row) grid.rows.push({ name: '', values: [] });
  grid.rows[row]!.name = name;
  delete grid.rows[row]!.key;
}

export function addRows(grid: Grid, count: number): void {
  for (let i = 0; i < count; i++) grid.rows.push({ name: '', values: [] });
}

export function addColumns(grid: Grid, count: number): void {
  for (let i = 0; i < count; i++) grid.categories.push('');
}

export function removeRows(grid: Grid, rows: ReadonlySet<number>): void {
  grid.rows = grid.rows.filter((_, i) => !rows.has(i));
}

/** Removes the columns and returns the names of those that were usable categories. */
export function removeColumns(grid: Grid, columns: ReadonlySet<number>): string[] {
  const removed = [...columns].filter((c) => c < grid.categories.length && columnProblem(grid, c) === null).map((c) => grid.categories[c]!.trim());
  grid.categories = grid.categories.filter((_, c) => !columns.has(c));
  for (const row of grid.rows) row.values = row.values.filter((_, c) => !columns.has(c));
  return removed;
}

/** pyDEA's page count and first row of a page (dea_utils.calculate_nb_pages, calculate_start_row_index). */
export function pageCount(rows: number, pageSize: number): number {
  return Math.max(Math.ceil(rows / pageSize), 1);
}
