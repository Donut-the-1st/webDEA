/**
 * Cells pasted from a spreadsheet, without a browser: reading the clipboard's
 * text and writing the text to copy (src/ui/clipboard.ts), and putting the
 * cells in the table (src/ui/grid.ts).
 */
import fs from 'node:fs';
import { describe, expect, test } from 'vitest';
import { cellsFromText, decimalExample, gridCells, pasteMark, readBlock, readPasted, screenTableCells, textFromCells } from '../src/ui/clipboard.ts';
import { addRows, cell, claimNames, columnProblem, emptyGrid, gridFromCells, gridFromTable, gridToInput, gridToSave, letterOf, nameProblems, pasteCells, setCell, setName, unheadedLetters } from '../src/ui/grid.ts';
import type { Grid } from '../src/ui/grid.ts';
import type { ScreenTable } from '../src/ui/screen-tables.ts';
import { readCsvData, safeCsvText } from '../src/io/index.ts';

describe('cellsFromText', () => {
  test('reads tabs, rows, quotes and line breaks in cells', () => {
    expect(cellsFromText('a\t"x\ny"\r\n\t2\r\n')).toEqual([['a', 'x\ny'], ['', '2']]);
    expect(cellsFromText('"say ""hi"""\t1')).toEqual([['say "hi"', '1']]);
    expect(cellsFromText('a\t"x\r\ny\tz"\t3\r\n')).toEqual([['a', 'x\ny\tz', '3']]);
    expect(cellsFromText('5\r\n')).toEqual([['5']]);
    expect(cellsFromText('')).toEqual([]);
    expect(cellsFromText('1,5;2\t3')).toEqual([['1,5;2', '3']]);
  });

  test('quotes that do not enclose a whole cell are ordinary characters', () => {
    // as Excel copies them: it puts quotes only around a cell with a tab or a line break
    expect(cellsFromText('A\t10\r\n"B\t20\r\nC\t30\r\n')).toEqual([['A', '10'], ['"B', '20'], ['C', '30']]);
    expect(cellsFromText('"North" ward\t1\r\n"South"\t2\r\n')).toEqual([['"North" ward', '1'], ['South', '2']]);
    expect(cellsFromText('5"\t"a""\tb\n""\tx\n')).toEqual([['5"', '"a""', 'b'], ['', 'x']]);
    expect(cellsFromText('"a\n""b""\tc"\t"d\n"\n')).toEqual([['a\n"b"\tc', 'd\n']]);
    expect(cellsFromText('"a"\n')).toEqual([['a']]);
  });

  test('the cells of a range that Excel copied', () => {
    const { text } = JSON.parse(fs.readFileSync(new URL('./fixtures/excel-copied.json', import.meta.url), 'utf8')) as { text: string[] };
    expect(cellsFromText(text.join(''))).toEqual([
      ['DMU', 'Staff', 'Share', 'Money', 'Note', ''],
      // 0.3333 and 1234, as they were shown
      ['M\u0101ori', '1.5', '0.33', '1,234', 'line 1\nline 2', ''],
      ['"North" ward', '-2.25', '', '1,234,567.5', 'a\tb', ''],
      ['"B', '0.1', '12.00', '', '5"', ''],
      // Excel copies the quotes of this name as they are, like those that other programs put around a cell
      ['South', '0.0000001', '0.50', '7', 'say "hi"\nthere', ''],
      ['=1+1', '3', '0.25', '8', 'x, y', ''],
      ['"C', '1', '2', '3', 'x', ''],
      ['6"', '4', '5', '6', 'y', ''],
      ['', '', '', '', '', ''],
    ]);
  });

  test('a quote that is closed in another cell is an ordinary character if every line then has the cells of the first row', () => {
    expect(cellsFromText('N\tX\n"B\t5"\n')).toEqual([['N', 'X'], ['"B', '5"']]);
    expect(cellsFromText('N\tX\n"B\t1\nC\t2\n5"\t3\n')).toEqual([['N', 'X'], ['"B', '1'], ['C', '2'], ['5"', '3']]);
    // these are quotes around a cell
    expect(cellsFromText('N\tX\n"a\tb"\t1\n')).toEqual([['N', 'X'], ['a\tb', '1']]);
    expect(cellsFromText('N\tX\n1\t"a\nb"\n')).toEqual([['N', 'X'], ['1', 'a\nb']]);
    expect(cellsFromText('"a\nb"\n"c\nd"\n')).toEqual([['a\nb'], ['c\nd']]);
    // the line ends inside a cell, so it is not a whole row
    expect(cellsFromText('N\tX\tY\n"a\tb"\t"x\ny"\t1\n')).toEqual([['N', 'X', 'Y'], ['a\tb', 'x\ny', '1']]);
    expect(cellsFromText('N\tX\tY\n"B\t5"\t6"\n')).toEqual([['N', 'X', 'Y'], ['"B', '5"', '6"']]);
    // the first cell has quotes, so the program puts them around cells
    expect(cellsFromText('"N"\tX\n"a\tb\nc"\t1\n')).toEqual([['N', 'X'], ['a\tb\nc', '1']]);
  });

  test('many quotes without a partner are read in a time that grows with the text only', () => {
    const line = '"B\t""""\t""x\t5"x\n';
    const started = performance.now();
    const rows = cellsFromText(line.repeat(100_000));
    expect(rows).toHaveLength(100_000);
    expect(rows[99_999]).toEqual(['"B', '"', '""x', '5"x']);
    expect(cellsFromText(`"a${'\t""'.repeat(200_000)}`)[0]).toHaveLength(200_001);
    // reading each quote to the end of the text would take minutes
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  test('a wide row of cells with tabs or line breaks is read in a time that grows with the text only', () => {
    const headings = Array.from({ length: 16_000 }, (_, i) => `H${i}`).join('\t');
    for (const cell of ['a\tb', 'a\nb']) {
      const started = performance.now();
      const rows = cellsFromText(`${headings}\n${Array.from({ length: 16_000 }, () => `"${cell}"`).join('\t')}\n`);
      expect(rows[1]).toHaveLength(16_000);
      expect(new Set(rows[1])).toEqual(new Set([cell]));
      // reading the row again for each of its cells takes seconds
      expect(performance.now() - started).toBeLessThan(1_000);
    }
  });

  test('a blank cell of a single column is a row of its own, also the last one', () => {
    expect(cellsFromText('1\r\n\r\n3\r\n')).toEqual([['1'], [''], ['3']]);
    expect(cellsFromText('1\r\n\r\n')).toEqual([['1'], ['']]);
  });

  test('an empty line below several columns is no row at the end, and has no cells in between', () => {
    expect(cellsFromText('1\t2\n\n3\t4\n\n\n')).toEqual([['1', '2'], [], ['3', '4']]);
    // a row of blank cells stays
    expect(cellsFromText('1\t2\r\n\t\r\n')).toEqual([['1', '2'], ['', '']]);
  });

  test("the ' that webDEA puts before a formula is taken away, and no other", () => {
    for (const text of ['=1+1', '+x', '-a', '@b', ' =1', '\uFF1Dx']) expect(cellsFromText(`${safeCsvText(text)}\t1`)).toEqual([[text, '1']]);
    expect(cellsFromText("'abc\t'\t'-")).toEqual([["'abc", "'", "'-"]]);
  });
});

describe('textFromCells', () => {
  test('puts tabs between the cells and ends each row, with quotes only where they are needed', () => {
    expect(textFromCells([['DMU', 'Staff, FTE'], ['A', 1]])).toBe('DMU\tStaff, FTE\r\nA\t1\r\n');
    expect(textFromCells([['x\ty', 'a\nb', 'a\r\n"b"', '']])).toBe('"x\ty"\t"a\nb"\t"a\n""b"""\t\r\n');
    expect(textFromCells([['"B', '"North" ward', '5"']])).toBe('"""B"\t"""North"" ward"\t5"\r\n');
    expect(textFromCells([])).toBe('');
  });

  test('numbers keep every digit, and are never taken for formulas', () => {
    expect(textFromCells([[1 / 3, -0.5, 1e-10, 2019, 1e21]])).toBe('0.3333333333333333\t-0.5\t1e-10\t2019\t1e+21\r\n');
    expect(textFromCells([['-0.5', '001', '-']])).toBe('-0.5\t001\t-\r\n');
  });

  test("text like a formula gets a leading ', by the rule of the safe csv files", () => {
    for (const text of ['=1+1', '+x', '-x', '@b', ' =1', '\uFF1Dx', "=HYPERLINK('a')"]) {
      expect(textFromCells([[text]])).toBe(`'${text}\r\n`);
      expect(safeCsvText(text)).toBe(`'${text}`);
    }
    expect(textFromCells([['=1\t2']])).toBe('"\'=1\t2"\r\n');
    // numbers to Python, but Excel makes a formula of them
    expect(textFromCells([['-inf', '-1_000', '-1.5e-3', '+.5', '-1e999']])).toBe("'-inf\t'-1_000\t-1.5e-3\t+.5\t'-1e999\r\n");
  });

  test('cellsFromText reads every text back as it was', () => {
    const texts = ['=1+1', '-x', '\t=1', "'=1+1", "''=1", "'-", "'", "''=", "'a", '001', 'M\u0101ori', '"B', '"', '""', '"a"', '"North" ward', '5"', 'a"\tb', '"a\nb', 'a\n"b"\t', '\n', ' ', 'a,b;c', ''];
    const column = texts.map((text) => [text, 'x']);
    expect(cellsFromText(textFromCells(column))).toEqual(column);
    expect(cellsFromText(textFromCells([texts, texts]))).toEqual([texts, texts]);
    // without a mark, the lines of these look like rows
    for (const text of ['a\tb\nc', 'x\ty']) {
      const table = [['N', 'X', 'Y'], [text, 'l1\nl2', 'z'], ['k', text, 'l1\nl2']];
      expect(cellsFromText(textFromCells(table))).toEqual(table);
      expect(cellsFromText(textFromCells(table.map((row) => row.slice(0, 2))))).toEqual(table.map((row) => row.slice(0, 2)));
    }
    expect(cellsFromText(textFromCells(texts.map((text) => [text])))).toEqual(texts.map((text) => [text]));
  });
});

describe('the cells to copy', () => {
  test('a table of results: a heading over several columns is in its first one, and the notes are left out', () => {
    const column = (text: string, span = 1) => ({ text, span, numeric: false });
    const table: ScreenTable = {
      headings: [[column(''), column('Input orientation', 2), column('')], [column('DMU'), column('CRS'), column('VRS'), column('Returns to scale')]],
      rows: [
        [{ value: 2019, kind: 'name' }, { value: 1 / 3 }, { value: 1e-12, noise: true }, { value: 'IRS' }],
        [{ value: 'B', kind: 'name' }, { value: 'Infeasible' }, null, null],
      ],
      notes: ['Run date: today'],
      statuses: ['Infeasible'],
    };
    expect(screenTableCells(table)).toEqual([
      ['', 'Input orientation', '', ''],
      ['DMU', 'CRS', 'VRS', 'Returns to scale'],
      [2019, 1 / 3, 1e-12, 'IRS'],
      ['B', 'Infeasible', '', ''],
    ]);
  });

  test('the data, which comes back as it was when it is pasted', () => {
    const grid = gridFromTable(readCsvData('DMU,I,"O, ""x"""\n=1+1,0.1,2\n001,,-4\n"""B",n/a,1e-7\n'));
    setCell(grid, 1, 1, '-4.50');
    // a row without a name or a value is not copied
    addRows(grid, 1);
    grid.rows[3]!.name = '';
    const cells = gridCells(grid);
    expect(cellsFromText(textFromCells(cells))).toEqual([['DMU', 'I', 'O, "x"'], ['=1+1', '0.1', '2'], ['001', '', '-4.50'], ['"B', 'n/a', '1e-7']]);
  });

  test('a date and a TRUE cell are copied as the table shows them', () => {
    const grid = small();
    grid.rows[0]!.values = ['1', '2026-01-02 00:00:00'];
    grid.rows[0]!.originals = [true, new Date(Date.UTC(2026, 0, 2))];
    expect(textFromCells(gridCells(grid).slice(1, 2))).toBe('A\t1\t2026-01-02 00:00:00\r\n');
  });
});

describe('the decimal mark of pasted cells', () => {
  test('is a question only if a comma leaves it open', () => {
    expect(pasteMark([['1.234', '987']])).toBe(null);
    expect(pasteMark([['1,234', '987']])).toBe('ask');
    expect(pasteMark([['1,234.5', '987']])).toBe('.');
    expect(pasteMark([['2,5', '987']])).toBe(',');
    expect(pasteMark([[' 1,234.50 ', '1,234']])).toBe('.');
    expect(pasteMark([['1,234,567', '1,234']])).toBe('.');
    expect(pasteMark([[',5']])).toBe(',');
    expect(pasteMark([['2,5', '12.34']])).toBe('ask');
    expect(pasteMark([['1.234', 'Auckland, NZ', '5,']])).toBe(null);
    expect(pasteMark([['', 'abc']])).toBe(null);
    expect(pasteMark([])).toBe(null);
  });

  test('the value to ask about is one that both marks can read', () => {
    expect(decimalExample([['2,5', '12.34'], [' 1,234 ']])).toBe('1,234');
    expect(decimalExample([['7', '2,5', '12.34']])).toBe('2,5');
  });

  test('numbers are written as the table writes them, and other text stays', () => {
    expect(readPasted([['1,234.50', ' 7.0 ', '', ' ', 'n/a', '-3']], '.')).toEqual([['1234.5', '7', '', '', 'n/a', '-3']]);
    expect(readPasted([['1.234,5', '1.234', '2,5']], ',')).toEqual([['1234.5', '1234', '2.5']]);
    expect(readPasted([['1.234', '0.50', '1e3']], null)).toEqual([['1.234', '0.5', '1000']]);
    // as in a semicolon file, a number that does not fit the mark is not taken for one
    expect(readPasted([['12.34', '2,5']], ',')).toEqual([['12.34?', '2.5']]);
  });

  test('headings and DMU names are not numbers to read', () => {
    const cells = [['DMU', '2,019'], ['001', '1,5'], ['1,234', '2,5']];
    expect(readBlock(cells, -1, -1, ',')).toEqual([['DMU', '2,019'], ['001', '1.5'], ['1,234', '2.5']]);
    expect(readBlock([['007', '1.50']], 3, -1, null)).toEqual([['007', '1.5']]);
    expect(readBlock([['1.50'], ['1.50']], -1, 2, null)).toEqual([['1.50'], ['1.5']]);
    expect(readBlock([['1.50'], [], ['1.50']], 0, 0, null)).toEqual([['1.5'], [], ['1.5']]);
  });
});

const small = (): Grid => gridFromTable(readCsvData('DMU,I,O\nA,1,2\nB,3,4\nC,5,6\n'));
const texts = (grid: Grid) => [[grid.dmuHeader, ...grid.categories], ...grid.rows.map((row, r) => [row.name, ...grid.categories.map((_, c) => cell(grid, r, c))])];

describe('pasteCells', () => {
  test('at a cell, changes only its own cells', () => {
    const grid = small();
    pasteCells(grid, 1, 0, [['7', '8'], ['9', '10']]);
    expect(texts(grid)).toEqual([['DMU', 'I', 'O'], ['A', '1', '2'], ['B', '7', '8'], ['C', '9', '10']]);
  });

  test('at a name, a heading and the heading of the names', () => {
    const grid = small();
    pasteCells(grid, 1, -1, [['X', '7'], ['Y', '8']]);
    expect(texts(grid)).toEqual([['DMU', 'I', 'O'], ['A', '1', '2'], ['X', '7', '4'], ['Y', '8', '6']]);
    pasteCells(grid, -1, 1, [['Out'], ['0']]);
    expect(texts(grid)).toEqual([['DMU', 'I', 'Out'], ['A', '1', '0'], ['X', '7', '4'], ['Y', '8', '6']]);
    pasteCells(grid, -1, -1, [['Unit', 'In', 'Out', 'New']]);
    expect(texts(grid)[0]).toEqual(['Unit', 'In', 'Out', 'New']);
  });

  test('adds the rows and columns it needs, and names them as typing does', () => {
    const grid = small();
    pasteCells(grid, 2, 1, [['7', '8'], ['9', '10']]);
    expect(texts(grid)).toEqual([['DMU', 'I', 'O', 'Category3'], ['A', '1', '2', ''], ['B', '3', '4', ''], ['C', '5', '7', '8'], ['DMU4', '', '9', '10']]);
    expect(letterOf(grid, 2)).toBe('D');
  });

  test('leaves the cells alone that a shorter row does not have, and empties those under blank cells', () => {
    const grid = small();
    pasteCells(grid, 0, -1, [['A2', '', '9'], ['B2'], [], ['D', '1']]);
    expect(texts(grid)).toEqual([['DMU', 'I', 'O'], ['A2', '', '9'], ['B2', '3', '4'], ['C', '5', '6'], ['D', '1', '']]);
    claimNames(grid, []);
    expect(gridToInput(grid).data.values).toEqual([[null, 9], [3, 4], [5, 6], [1, null]]);
  });

  test('ends as typing the same values does', () => {
    const block = [['', 'In', ''], ['', '1', '-2'], ['B', '', 'x'], ['', '', ''], ['E', '5', '6']];
    const pasted = small();
    pasteCells(pasted, -1, -1, block);
    const typed = small();
    typed.dmuHeader = '';
    typed.categories[0] = 'In';
    typed.categories[1] = '';
    block.slice(1).forEach(([name, ...values], r) => {
      setName(typed, r, name!);
      values.forEach((value, c) => setCell(typed, r, c, value));
    });
    expect(pasted).toEqual(typed);
  });
});

describe('gridFromCells', () => {
  test('is the table that a file with these cells gives', () => {
    const cells = [['DMU ', ' I', '2019', ''], [' A', '1', '2', '3'], ['001', '', '5', '']];
    const grid = gridFromCells(cells);
    expect(grid).toEqual(gridFromTable(readCsvData(cells.map((row) => row.join(',')).join('\n'))));
    claimNames(grid, []);
    // a heading that is a number can be used, as in a file
    expect(columnProblem(grid, 1)).toBeNull();
    expect(unheadedLetters(grid)).toEqual(['D']);
  });

  test('keeps every cell in its place, also beside blank names, blank rows and short rows', () => {
    const grid = gridFromCells([['', 'I'], ['', '1'], ['', ''], [], ['D', '4', '5'], ['E']]);
    expect(texts(grid)).toEqual([['', 'I', ''], ['', '1', ''], ['', '', ''], ['', '', ''], ['D', '4', '5'], ['E', '', '']]);
    expect(nameProblems(grid)).toBe('Row 2 has no DMU name.');
  });

  test('a saved table comes back as it was', () => {
    const grid = small();
    setCell(grid, 1, 1, '');
    const { header, rows } = gridToSave(grid);
    expect(gridToSave(gridFromCells([header, ...rows].map((row) => row.map(String))))).toEqual({ header, rows });
  });

  test('an empty table takes a paste', () => {
    const grid = emptyGrid(2, 1);
    pasteCells(grid, 0, 0, [['1', '2'], ['3', '4'], ['5', '6']]);
    expect(texts(grid)).toEqual([['', 'Category1', 'Category2'], ['DMU1', '1', '2'], ['DMU2', '3', '4'], ['DMU3', '5', '6']]);
  });
});
