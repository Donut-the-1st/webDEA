/**
 * Cells copied from a spreadsheet, as text: tabs between the cells, a line
 * for each row, and quotes around a cell with a tab, a quote or a line break.
 * No DOM, so it is tested in Node.
 */
import { numberText } from './grid.ts';
import { pyStrip } from '../core/params.ts';
import { decimalMark, readPythonCsv, unguardedText, valueAsRead, valueToAskAbout } from '../io/index.ts';
import type { DecimalMark } from '../io/index.ts';

/**
 * The cells of copied text. A row can have fewer cells than others. The `'`
 * that webDEA puts before text like a formula when it copies a table is
 * taken away.
 */
export function cellsFromText(text: string): string[][] {
  const rows = readPythonCsv(text, '\t').map((row) => row.map(unguardedText));
  // a blank cell of a single column is an empty line, which is read as a row without cells
  if (rows.every((row) => row.length <= 1)) return rows.map((row) => (row.length ? row : ['']));
  while (rows.at(-1)?.length === 0) rows.pop();
  return rows;
}

/** The cells as values are read: without the spaces around them. */
const strippedCells = (cells: readonly (readonly string[])[]): string[] => cells.flatMap((row) => row.map(pyStrip));

/**
 * The decimal mark that pasted values show, 'ask' if they don't settle it.
 * Null without a comma before a digit: numbers are then read with a point, as
 * in the table, and 1.234 is not a question.
 */
export function pasteMark(cells: readonly (readonly string[])[]): DecimalMark | 'ask' | null {
  const values = strippedCells(cells);
  return values.some((text) => /,\d/.test(text)) ? decimalMark(values) : null;
}

/** The value to show in the question about the decimal mark (pasteMark is 'ask'). */
export function decimalExample(cells: readonly (readonly string[])[]): string {
  return valueToAskAbout(strippedCells(cells))!;
}

/** Pasted values with their numbers as the table writes them, by the rules for semicolon files. */
export function readPasted(cells: string[][], mark: DecimalMark | null): string[][] {
  return cells.map((row) =>
    row.map((text) => {
      const value = valueAsRead(pyStrip(text), mark ?? '.');
      return typeof value === 'number' ? numberText(value) : value;
    }),
  );
}

/** The cells of a block pasted at this row and column that are values, not headings (row -1) or DMU names (column -1). */
export function valuesOf(cells: readonly (readonly string[])[], row: number, column: number): string[][] {
  return cells.slice(row < 0 ? 1 : 0).map((line) => line.slice(column < 0 ? 1 : 0));
}

/** A block to paste at this row and column with its values read (readPasted). Headings and names stay as they are. */
export function readBlock(cells: readonly (readonly string[])[], row: number, column: number, mark: DecimalMark | null): string[][] {
  const values = readPasted(valuesOf(cells, row, column), mark);
  const firstRow = row < 0 ? 1 : 0;
  return cells.map((line, i) => (i < firstRow ? [...line] : [...line.slice(0, column < 0 ? 1 : 0), ...values[i - firstRow]!]));
}
