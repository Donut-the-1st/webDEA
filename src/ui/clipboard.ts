/**
 * Cells copied from or for a spreadsheet, as text: tabs between the cells, a
 * line for each row, and quotes around a cell with a tab or a line break.
 * No DOM, so it is tested in Node.
 */
import { gridToSave, numberText } from './grid.ts';
import type { Grid } from './grid.ts';
import type { ScreenTable } from './screen-tables.ts';
import { pyStrip } from '../core/params.ts';
import { decimalMark, guardedText, nameText, unguardedText, valueAsRead, valueToAskAbout } from '../io/index.ts';
import { universalNewlines } from '../io/text.ts';
import type { DecimalMark, OutputValue } from '../io/index.ts';

/** Where the quote that closes the cell starting with a quote at `start` is, or -1 if the quotes don't enclose the whole cell. */
function closingQuote(text: string, start: number): number {
  let quote = text.indexOf('"', start + 1);
  // two quotes are one in the cell
  while (quote >= 0 && text[quote + 1] === '"') quote = text.indexOf('"', quote + 2);
  const next = text[quote + 1];
  return next === undefined || next === '\t' || next === '\n' ? quote : -1;
}

/** What quotesOfTwoCells has read of a row, so that each line is read once and not again for every cell. */
interface RowLines {
  /** Where the first line not read yet starts. */
  next: number;
  /** The lines read have as many cells as the first row. */
  fit: boolean;
  /** Where the last cell with an unpaired quote at its start is in the last line read, if no other unpaired quote follows; else -1. */
  openCell: number;
}

/** Reads the lines of the row up to the one with `close` in it, as long as they fit. */
function readLines(text: string, lines: RowLines, close: number, width: number): void {
  while (lines.fit && lines.next <= close) {
    const end = text.indexOf('\n', lines.next);
    const line = text.slice(lines.next, end < 0 ? undefined : end);
    lines.fit = line.split('\t').length === width;
    // two quotes are one in a cell, so a run of them is paired if it is even
    const unpaired = [...line.matchAll(/"+/g)].findLast(([quotes]) => quotes.length % 2 === 1);
    lines.openCell = unpaired && line[unpaired.index - 1] === '\t' ? lines.next + unpaired.index : -1;
    lines.next = end < 0 ? text.length + 1 : end + 1;
  }
}

/**
 * Whether the quotes at `start` and `close` are in two cells, such as `"B` and
 * `5"`, and not around one with tabs or line breaks: each line from the start
 * of the row to the second quote then has as many cells as the first row, and
 * the last one does not end inside a cell with quotes of its own.
 *
 * Two kinds of text are still read wrongly, as the copied text doesn't settle
 * them. `"B` and a later `5"` become one cell in the first row, in a single
 * column, if the first cell of the text has quotes around it, or if an earlier
 * cell of the row has quotes around a tab or a line break. And a cell with
 * both tabs and line breaks is split if its lines look like rows.
 */
function quotesOfTwoCells(text: string, lines: RowLines, start: number, close: number, width: number): boolean {
  if (width < 2 || !/[\t\n]/.test(text.slice(start, close))) return false;
  readLines(text, lines, close, width);
  return lines.fit && lines.openCell <= close;
}

/**
 * The rows of copied text. Excel copies a cell such as `"North" ward` as it
 * is, which a csv reader would take for a quoted one, so quotes count only if
 * they enclose a whole cell. An empty line is a row without cells.
 */
function readRows(copied: string): string[][] {
  const text = universalNewlines(copied);
  const rows: string[][] = [];
  const cellEnd = /[\t\n]|$/g;
  let row: string[] = [];
  const linesFrom = (rowStart: number): RowLines => ({ next: rowStart, fit: true, openCell: -1 });
  let lines = linesFrom(0);
  // quotes around the first cell: the program puts them around cells, as textFromCells does if one has a tab
  const quotesCells = text[0] === '"' && closingQuote(text, 0) >= 0;
  for (let start = 0; start < text.length; ) {
    // without a partner it is read only up to the next single quote, so the time grows with the text
    let close = text[start] === '"' ? closingQuote(text, start) : -1;
    if (close >= 0 && !quotesCells && quotesOfTwoCells(text, lines, start, close, rows[0]?.length ?? 0)) close = -1;
    cellEnd.lastIndex = close < 0 ? start : close + 1;
    const end = cellEnd.exec(text)!.index;
    if (close >= 0) row.push(text.slice(start + 1, close).replaceAll('""', '"'));
    else if (row.length || text[end] === '\t' || end > start) row.push(text.slice(start, end));
    if (text[end] !== '\t') {
      rows.push(row);
      row = [];
      lines = linesFrom(end + 1);
    } else if (end + 1 === text.length) {
      // the last cell is blank
      rows.push([...row, '']);
    }
    start = end + 1;
  }
  return rows;
}

/**
 * The cells of copied text. A row can have fewer cells than others. The `'`
 * that webDEA puts before text like a formula when it copies a table is
 * taken away.
 */
export function cellsFromText(text: string): string[][] {
  const rows = readRows(text).map((row) => row.map(unguardedText));
  // a blank cell of a single column is an empty line, which is read as a row without cells
  if (rows.every((row) => row.length <= 1)) return rows.map((row) => (row.length ? row : ['']));
  while (rows.at(-1)?.length === 0) rows.pop();
  return rows;
}

/** A cell as it is copied. A quote at the start would be taken for one around the cell, so such a cell gets quotes too. */
function copiedCell(value: OutputValue, quoted = false): string {
  if (typeof value === 'number' && !quoted) return String(value);
  const text = guardedText(universalNewlines(String(value)));
  return quoted || /^"|[\t\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The text to copy for these cells, which Excel and cellsFromText read. Text like a formula gets a leading `'`, as in the safe csv files. */
export function textFromCells(rows: readonly (readonly OutputValue[])[]): string {
  // tabs in a cell can make its lines look like rows: quotes around the first cell say that they are not (readRows)
  const hasTab = rows.some((row) => row.some((value) => typeof value === 'string' && value.includes('\t')));
  return rows.map((row, r) => `${row.map((value, c) => copiedCell(value, hasTab && r + c === 0)).join('\t')}\r\n`).join('');
}

/** A table of the Solution tab as cells: its headings, then its rows with their exact values. The notes are left out. */
export function screenTableCells(table: ScreenTable): OutputValue[][] {
  return [
    // a heading over several columns is in the first of them
    ...table.headings.map((row) => row.flatMap(({ text, span }) => [text, ...Array<string>(span - 1).fill('')])),
    ...table.rows.map((row) => row.map((cell) => cell?.value ?? '')),
  ];
}

/** The data table as cells: its headings, then the rows that are saved. A date or TRUE/FALSE is as the table shows it. */
export function gridCells(grid: Grid): OutputValue[][] {
  const { header, rows } = gridToSave(grid);
  const shown = (value: (typeof rows)[number][number]) => (typeof value === 'boolean' ? Number(value) : value instanceof Date ? nameText(value) : value);
  return [[...header], ...rows.map((row) => row.map(shown))];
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

/** Whether a pasted value is a number only if a comma in it is read, as its decimal mark or between its thousands. */
export function needsComma(text: string): boolean {
  const mark = pasteMark([[text]]);
  return text.includes(',') && (mark === 'ask' || typeof valueAsRead(pyStrip(text), mark ?? '.') === 'number');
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
