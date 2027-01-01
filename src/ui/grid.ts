/**
 * The data table the page edits, as pyDEA's GUI table holds it
 * (gui_modules/table_gui.py): a header row (the DMU column's header, then
 * the categories) and one row per DMU of cell texts. No DOM, so it is tested
 * in Node.
 *
 * pyDEA's rules: a data cell is valid if Python's float() reads it as a
 * finite number that is not negative; 0 is valid but highlighted. A column can
 * be chosen (input, output or categorical variable) only if its header is a
 * valid category name, it has at least one valid value and no invalid one.
 * Empty cells are missing values, which the run handles as MISSING_VALUES
 * says. A column that is chosen stays chosen whatever happens to its cells or
 * header, and stops the run while it can't be used; other columns that can't
 * be used are left out of the run. A row is a DMU only if it has a name or a
 * value in a column with a header, so a note beside the table is kept but
 * never reaches a run.
 */
import { categoryNameProblem, isPyFloat, pyFloat, pyStrip } from '../core/params.ts';
import { isBadValue } from '../core/bad-cells.ts';
import { DeaError } from '../core/params.ts';
import type { DeaData } from '../core/data.ts';
import { columnLetter, describeBadCells, describeNameProblems, describeSameKeys, nameText, shownText } from '../io/read-data.ts';
import type { DataTable, InputData, Name, RawValue } from '../io/read-data.ts';
import type { DataTableToSave } from '../io/data-file.ts';
import type { ColumnUse } from './settings.ts';

export interface GridRow {
  /** The DMU name as shown. */
  name: string;
  /** The name as the file had it (a number stays a number in the output), while `name` is still its text. */
  original?: Name;
  /** For a name from a number or TRUE/FALSE cell: what pyDEA's dictionary takes it for (DataRow.key), until it is typed again. */
  key?: string;
  /** Cell texts by column; missing cells are empty. */
  values: string[];
  /** The date and TRUE/FALSE cells of the file by column, saved with their type until typed over. */
  originals?: (Date | boolean | undefined)[];
  /** The bad values typed since the file was read: a message shows them as typed, and others as the number read. */
  typed?: (boolean | undefined)[];
}

/** The category name of a column: what the parameters and weight restrictions call it (pyDEA's current_categories). */
export interface ColumnName {
  name: string;
  /**
   * Whether the name is the column's, so that no other column can have it: it
   * is chosen, or can be used under this heading. Otherwise the name is only
   * remembered, to rename the category when the heading changes.
   */
  held: boolean;
  /**
   * The column has this name though it can't be typed as one: the loaded file
   * has a number as its heading (loadedNumber), or a parameters file gave the
   * column the name (claimColumn). It stays usable under that heading; renamed, it can't be
   * typed back.
   */
  claimed?: boolean;
}

export interface Grid {
  dmuHeader: string;
  categories: string[];
  rows: GridRow[];
  /** By column: the file's letter of a column loaded with values but no header, to find it by. */
  fileLetters?: (string | undefined)[];
  /** By column: its place in the loaded file (1 for column A), see letterOf. Columns added since can be left out at the end. */
  places?: number[];
  /** By column, as claimNames keeps them. Without them, columns are told apart by their headers alone. */
  names?: (ColumnName | undefined)[];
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
  if (isBadValue(value)) return 'invalid';
  if (value === 0) return 'zero';
  return 'valid';
}

export function cell(grid: Grid, row: number, column: number): string {
  return grid.rows[row]?.values[column] ?? '';
}

/** Whether a row is a DMU: it has a name, or a value in a column with a header. */
function isDataRow(grid: Grid, row: GridRow): boolean {
  return row.name.trim() !== '' || row.values.some((v, c) => v.trim() !== '' && pyStrip(grid.categories[c] ?? '') !== '');
}

/** The rows that are DMUs. */
export function dataRowIndices(grid: Grid): number[] {
  return grid.rows.flatMap((row, i) => (isDataRow(grid, row) ? [i] : []));
}

/** The file's letters of the columns that still have values but no header. */
export function unheadedLetters(grid: Grid): string[] {
  return (grid.fileLetters ?? []).flatMap((letter, c) =>
    letter && pyStrip(grid.categories[c] ?? '') === '' && grid.rows.some((_, r) => cell(grid, r, c).trim() !== '') ? [letter] : [],
  );
}

/** The place of a column: the one it has in the loaded file, and for a column added since, the ones after the last in use. */
function placeOf(grid: Grid, column: number): number {
  const { places } = grid;
  // a table that was not loaded: the DMU names are in column A
  if (!places) return column + 2;
  return places[column] ?? places.reduce((last, place) => Math.max(last, place), 1) + column - places.length + 1;
}

/** The letter of a column, as every message and label gives it. It does not change when others are added or removed from a loaded table. */
export function letterOf(grid: Grid, column: number): string {
  return columnLetter(placeOf(grid, column));
}

/** The number of a row as messages and labels give it: the headings are row 1, as in pyDEA's window. */
export function tableRow(index: number): number {
  return index + 2;
}

/** A DMU that has values but no name: its name cell is marked, and a run stops. */
export function isUnnamed(grid: Grid, index: number): boolean {
  const row = grid.rows[index]!;
  return row.name.trim() === '' && isDataRow(grid, row);
}

/** The category names as pyDEA's GUI checks them (stripped). */
export function headerNames(grid: Grid): string[] {
  return grid.categories.map(pyStrip);
}

/** Why a column's header is not a valid category, or null. */
export function headerProblem(grid: Grid, column: number): string | null {
  const headings = headerNames(grid);
  if (isClaimed(grid.names?.[column], headings[column]!)) return null;
  // with names kept, a header is a duplicate of the name another column holds
  const others = grid.names ? grid.categories.map((_, c) => (grid.names![c]?.held ? grid.names![c]!.name : '')) : headings;
  return categoryNameProblem(headings[column]!, column, others);
}

/** Whether the column has this heading as its name though it can't be typed as one (ColumnName.claimed). */
function isClaimed(own: ColumnName | undefined, heading: string): boolean {
  return own?.claimed === true && own.name === heading;
}

/**
 * Why a column can't be chosen (pyDEA's change_state_based_on_data), or null
 * if it can.
 */
export function columnProblem(grid: Grid, column: number): string | null {
  return headerProblem(grid, column) ?? valuesProblem(grid, column);
}

/** Why the values of a column can't be used, or null. */
function valuesProblem(grid: Grid, column: number): string | null {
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

/** Whether a column's values include one that can't be used (empty cells are missing values). */
function hasBadCell(grid: Grid, column: number): boolean {
  return dataRowIndices(grid).some((r) => cellKind(cell(grid, r, column)) === 'invalid');
}

/**
 * The name of a column of a file just loaded whose heading is a number: as in
 * pyDEA's window it can be chosen, although a number can't be typed as a name.
 * Not one with `;`, which separates the names in the parameters.
 */
function loadedNumber(grid: Grid, heading: string): ColumnName | undefined {
  return grid.places && isPyFloat(heading) ? { name: heading, held: false, claimed: true } : undefined;
}

/**
 * Gives columns their names after the table or a choice changed (pyDEA's
 * _recheck_columns), and returns the renamed categories, to rename in the
 * parameters and weight restrictions, all at once. A chosen column keeps its name
 * while its header can't be used. A column that is not chosen lets go of a
 * name it can't use, so that another column can have it. No restriction follows
 * such a column, so its new name is not returned, also not that of `first`.
 *
 * After a change of cells only (`edited`, the columns changed), only a column
 * that was edited, is not chosen and has no name can take one, unless an edited
 * column gives up a name that is the heading of another (pyDEA's
 * _frees_a_wanted_name). Then, and without `edited`, after a heading, a choice
 * or the columns changed, every column can. `first`, a column being chosen,
 * is offered its name before the others.
 */
export function claimNames(grid: Grid, roles: readonly (ColumnUse | null)[], edited?: readonly number[], first?: number): [string, string][] {
  const headings = headerNames(grid);
  const names = grid.categories.map((_, c) => (grid.names ? grid.names[c] : loadedNumber(grid, headings[c]!)));
  grid.names = names;
  /** By column: the name it had, as long as its restrictions are to be renamed with it. */
  const before = names.map((own) => own?.name);
  const chosen = (c: number) => (roles[c] ?? null) !== null;
  // a change of cells changes nothing for the other columns, and reading all
  // their values would make each edit of a large table slower
  const unchanged = (c: number) => edited !== undefined && !edited.includes(c);
  const usable = (c: number) => valuesProblem(grid, c) === null;
  let freed = false;
  names.forEach((own, c) => {
    if (!own || unchanged(c)) return;
    const had = own.held;
    own.held = chosen(c) || (had && own.name === headings[c] && usable(c));
    if (had && !own.held && headings.some((heading, other) => other !== c && heading === own.name)) freed = true;
  });
  if (edited && freed) return claimNames(grid, roles);
  const taken = (name: string, column: number) => names.some((n, c) => c !== column && n?.held && n.name === name);
  /** Gives column c its heading as its name, if it can have it and hasn't; says whether that freed another name. */
  const claim = (c: number) => {
    const heading = headings[c]!;
    const own = names[c];
    const claimed = isClaimed(own, heading);
    if (unchanged(c) || (!claimed && categoryNameProblem(heading, c, []) !== null) || taken(heading, c)) return false;
    const held = chosen(c) || usable(c);
    if (edited && (!held || chosen(c) || own?.held)) return false;
    if (own?.name === heading && own.held === held) return false;
    if (held) forgetName(names, heading, before);
    names[c] = { name: heading, held, claimed };
    return own !== undefined && own.held && own.name !== heading;
  };
  const order = [...headings.keys()];
  if (first !== undefined) order.unshift(first);
  // from the first column again after a name is freed, as a column before can
  // want it; only then, as starting again is slow with many columns
  for (let i = 0; i < order.length; i++) {
    if (claim(order[i]!)) i = -1;
  }
  for (const c of columnsInCircles(names, headings)) {
    names[c] = { name: headings[c]!, held: true };
    if (!chosen(c)) before[c] = undefined;
  }
  return names.flatMap((own, c): [string, string][] => {
    const old = chosen(c) && c !== first ? before[c] : undefined;
    return own && old !== undefined && old !== own.name ? [[old, own.name]] : [];
  });
}

/**
 * The columns that each wait for the name that the next one holds, for example
 * after two headings were swapped (pyDEA's _rename_circles). None of them can
 * be the first to take its name, so all have to take them at once.
 */
function columnsInCircles(names: readonly (ColumnName | undefined)[], headings: readonly string[]): number[] {
  const holders = new Map(names.flatMap((own, c): [string, number][] => (own?.held ? [[own.name, c]] : [])));
  /** By column that waits for a name: the column that holds it. */
  const waitsFor = new Map<number, number>();
  names.forEach((own, c) => {
    const holder = holders.get(headings[c]!);
    if (own?.held && holder !== undefined && holder !== c && categoryNameProblem(headings[c]!, c, []) === null) waitsFor.set(c, holder);
  });
  // a column is in no circle if it waits for one that does not wait, or if none
  // waits for it; without it the same can hold for another
  for (let size = -1; size !== waitsFor.size; ) {
    size = waitsFor.size;
    const waitedFor = new Set(waitsFor.values());
    for (const [c, holder] of waitsFor) if (!waitsFor.has(holder) || !waitedFor.has(c)) waitsFor.delete(c);
  }
  return [...waitsFor.keys()];
}

/** A column takes this name: no other may rename it as its old name, also not the one in `before` (claimNames). */
function forgetName(names: (ColumnName | undefined)[], name: string, before?: (string | undefined)[]): void {
  names.forEach((n, c) => {
    if (n?.name !== name) return;
    names[c] = undefined;
    if (before) before[c] = undefined;
  });
}

/**
 * The names that chosen columns took in these renames (claimNames) and that no
 * chosen column gave up in them. Restrictions on such a name were not written
 * for the column (leaveOutRestrictions). Not the name that column `ticked` took: it is
 * being chosen under that name.
 */
export function namesTaken(grid: Grid, roles: readonly (ColumnUse | null)[], renames: readonly [string, string][], ticked?: number): string[] {
  if (!renames.length) return [];
  const columns = new Map((grid.names ?? []).flatMap((own, c): [string, number][] => (own?.held && roles[c] ? [[own.name, c]] : [])));
  const ofChosen = renames.filter(([, name]) => columns.has(name));
  const givenUp = new Set(ofChosen.map(([old]) => old));
  return ofChosen.map(([, name]) => name).filter((name) => !givenUp.has(name) && columns.get(name) !== ticked);
}

/**
 * Forgets the names kept from headings the columns no longer have, and gives
 * columns the names of their headings: what a parameters file means by a name,
 * as pyDEA reads the data anew before it chooses the file's columns.
 */
export function namesFromHeadings(grid: Grid): void {
  const headings = headerNames(grid);
  grid.names = grid.names?.map((own, c) => (own?.name === headings[c] ? own : undefined));
  claimNames(grid, []);
}

/**
 * The column a parameters file means by a name, or null if the data has none
 * (pyDEA's claim_columns). It can be one with values that can't be used, which
 * then has the name, so that it can be chosen. As in pyDEA, it can also have a
 * heading that can't be typed as a name: a number, or one with `;`.
 */
export function claimColumn(grid: Grid, name: string): number | null {
  const names = (grid.names ??= []);
  const holder = names.findIndex((n) => n?.held && n.name === name);
  if (holder >= 0) return holder;
  const headings = headerNames(grid);
  const free = [...headings.keys()].filter((c) => headings[c] === name && name !== '' && !names[c]?.held);
  // as for a heading that can be typed, a column whose values can be used comes first
  const column = free.find((c) => valuesProblem(grid, c) === null) ?? free[0];
  if (column === undefined) return null;
  forgetName(names, name);
  names[column] = { name, held: true, claimed: categoryNameProblem(name, column, []) !== null };
  return column;
}

/**
 * Which column is meant by each of the names that a parameters file gives
 * (claimColumn) and more than one column has as its heading, as messages. If
 * the column can't be used, the message doesn't say that it is.
 */
export function describeRepeatedHeadings(grid: Grid, given: readonly string[]): string[] {
  const headings = headerNames(grid);
  return [...new Set(given)].flatMap((name) => {
    const columns = headings.flatMap((heading, c) => (name !== '' && heading === name ? [c] : []));
    if (columns.length < 2) return [];
    const letters = columns.map((c) => letterOf(grid, c));
    const used = columns.find((c) => grid.names?.[c]?.held && grid.names[c]!.name === name && columnProblem(grid, c) === null);
    const called = `Columns ${letters.slice(0, -1).join(', ')} and ${letters.at(-1)} are ${columns.length === 2 ? 'both' : 'all'} called ${name}.`;
    return [used === undefined ? called : `${called} Column ${letterOf(grid, used)} is used.`];
  });
}

/** The names that columns hold, in column order. */
export function categoryNames(grid: Grid): string[] {
  return (grid.names ?? []).flatMap((n) => (n?.held ? [n.name] : []));
}

/**
 * The names a weight restriction can mean: those that columns hold, then the
 * other headings, also of columns that can't be used (pyDEA's
 * current_categories and all_headings).
 */
export function columnNames(grid: Grid): string[] {
  return [...new Set([...categoryNames(grid), ...headerNames(grid)])].filter(Boolean);
}

/** The names a weight restriction could mean (columnNames) before columns were renamed, as [old name, new name]. */
export function namesBefore(grid: Grid, renames: readonly (readonly [string, string])[]): string[] {
  const taken = new Set(renames.map(([, name]) => name));
  return [...new Set([...columnNames(grid).filter((name) => !taken.has(name)), ...renames.map(([old]) => old)])];
}

/** What stops a run in a chosen column, to mark it: its header, or its cells. */
export function markedProblem(grid: Grid, column: number, use: ColumnUse | null): 'heading' | 'cells' | null {
  if (!use) return null;
  if (headerNames(grid)[column] !== grid.names?.[column]?.name) return 'heading';
  return hasBadCell(grid, column) ? 'cells' : null;
}

/** pyDEA's find_heading_problem: the chosen columns with no header, or one that can't be used, or null. */
export function chosenColumnProblem(grid: Grid, roles: readonly (ColumnUse | null)[]): string | null {
  const problems = headerNames(grid).flatMap((heading, c) => {
    if (!roles[c] || heading === grid.names?.[c]?.name) return [];
    const column = `Column ${letterOf(grid, c)} is chosen, but`;
    return [heading === '' ? `${column} it has no heading.` : `${column} its heading <${shownText(heading)}> can't be used.`];
  });
  return problems.length ? problems.join(' ') : null;
}

/** A cell as a message about it shows it (see describeBadCells). */
function shownValue(row: GridRow, column: number): string | number | null {
  const text = row.values[column] ?? '';
  if (text.trim() === '') return null;
  // a date at midnight without its time, and a time without the day Excel counts from
  if (row.originals?.[column] instanceof Date) return text.replace(/^1899-12-30 | 00:00:00$/, '');
  if (row.typed?.[column] || cellKind(text) !== 'invalid') return text;
  try {
    return pyFloat(text);
  } catch (error) {
    if (error instanceof DeaError) return text;
    throw error;
  }
}

/** The values that can't be used in the chosen columns, as pyDEA describes them, or null. */
export function badChosenCells(grid: Grid, roles: readonly (ColumnUse | null)[]): string | null {
  const headings = headerNames(grid);
  const categories = headings.map((heading, c) => (grid.names?.[c]?.held && grid.names[c]!.name === heading ? heading : ''));
  return describeBadCells(
    categories,
    dataRowIndices(grid).map((r) => [grid.rows[r]!.name.trim(), ...categories.map((_, c) => shownValue(grid.rows[r]!, c))]),
    categories.filter((name, c) => name !== '' && roles[c]),
  );
}

/** The categories a run can use, in column order (pyDEA's construct_categories). */
export function usableCategories(grid: Grid): string[] {
  const names = headerNames(grid);
  return names.filter((_, c) => columnProblem(grid, c) === null);
}

export function gridFromTable(table: DataTable): Grid {
  const text = (v: RawValue) => (typeof v === 'number' ? numberText(v) : typeof v === 'boolean' ? (v ? '1' : '0') : nameText(v));
  const categories = table.categories.map((c) => nameText(c));
  return {
    dmuHeader: table.dmuColumnName === null ? '' : nameText(table.dmuColumnName),
    categories,
    fileLetters: categories.map((c, i) => (c === '' ? columnLetter(table.columns[i]!) : undefined)),
    places: [...table.columns],
    rows: table.rows.map((row) => {
      const r: GridRow = { name: nameText(row.dmu), values: row.values.map(text) };
      if (typeof row.dmu === 'number') r.original = row.dmu;
      if (row.key !== `string:${r.name}`) r.key = row.key;
      if (row.values.some((v) => typeof v === 'boolean' || v instanceof Date)) {
        r.originals = row.values.map((v) => (typeof v === 'boolean' || v instanceof Date ? v : undefined));
      }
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
 * empty cell, and the DMU names as the file had them. A chosen column with no
 * values is given too, for the run to report them as missing.
 */
export function gridToInput(grid: Grid): InputData {
  const names = headerNames(grid);
  const columns = names.flatMap((name, c) => {
    const own = grid.names?.[c];
    const given = grid.names ? own?.held && own.name === name && !hasBadCell(grid, c) : columnProblem(grid, c) === null;
    return given ? [c] : [];
  });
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

/** The table to save (pyDEA's save_data_to_xlsx): every column, and every row with a name or a value in any of them. */
export function gridToSave(grid: Grid): DataTableToSave {
  return {
    header: [grid.dmuHeader, ...grid.categories],
    rows: grid.rows
      .filter((row) => row.name.trim() !== '' || row.values.some((v) => v.trim() !== ''))
      .map((row) => {
        const name = row.original !== undefined && nameText(row.original) === row.name ? row.original : row.name;
        return [name, ...grid.categories.map((_, c) => row.originals?.[c] ?? row.values[c] ?? '')];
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
  if (cellKind(text) === 'invalid') (target.typed ??= [])[column] = true;
  else if (target.typed) target.typed[column] = false;
  // a typed cell is saved as typed
  if (target.originals && column < target.originals.length) target.originals[column] = undefined;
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

/**
 * Puts pasted cells in the table from this row and column on, as if each was
 * typed; row -1 is the headings and column -1 the DMU names. Rows and columns
 * are added as needed. A blank cell empties the one it goes to, and the cells
 * that a shorter row doesn't have stay as they are.
 */
export function pasteCells(grid: Grid, row: number, column: number, cells: readonly (readonly string[])[]): void {
  cells.forEach((line, i) => {
    line.forEach((text, j) => {
      const r = row + i;
      const c = column + j;
      if (r >= 0 && c >= 0) setCell(grid, r, c, text);
      else if (r >= 0) setName(grid, r, text);
      else if (c < 0) grid.dmuHeader = text;
      else {
        if (grid.categories.length <= c) addColumns(grid, c + 1 - grid.categories.length);
        grid.categories[c] = text;
      }
    });
  });
}

/**
 * A pasted table as new data: the headings, then a row per DMU with its name
 * first. Every cell stays in its place, and headings follow the rules for a
 * file: one can be a number, and a column with values but no heading has none.
 */
export function gridFromCells(cells: readonly (readonly string[])[]): Grid {
  const [headings = [], ...lines] = cells;
  const width = cells.reduce((widest, line) => Math.max(widest, line.length), 1) - 1;
  const categories = Array.from({ length: width }, (_, c) => pyStrip(headings[c + 1] ?? ''));
  const places = categories.map((_, c) => c + 2);
  return {
    dmuHeader: pyStrip(headings[0] ?? ''),
    categories,
    fileLetters: categories.map((name, c) => (name === '' && lines.some((line) => pyStrip(line[c + 1] ?? '') !== '') ? columnLetter(places[c]!) : undefined)),
    places,
    rows: lines.map(([name = '', ...values]) => ({ name: pyStrip(name), values })),
  };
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
  const kept = <T>(list: T[]) => list.filter((_, c) => !columns.has(c));
  const places = grid.categories.map((_, c) => placeOf(grid, c));
  grid.categories = kept(grid.categories);
  if (grid.fileLetters) grid.fileLetters = kept(grid.fileLetters);
  if (grid.places) grid.places = kept(places);
  // Array.from: a filter would drop the holes of a sparse array, and move what comes after them
  if (grid.names) grid.names = kept(Array.from(grid.names));
  for (const row of grid.rows) {
    row.values = kept(row.values);
    if (row.originals) row.originals = kept(row.originals);
    if (row.typed) row.typed = kept(Array.from(row.typed));
  }
  return removed;
}

/** pyDEA's page count and first row of a page (dea_utils.calculate_nb_pages, calculate_start_row_index). */
export function pageCount(rows: number, pageSize: number): number {
  return Math.max(Math.ceil(rows / pageSize), 1);
}
