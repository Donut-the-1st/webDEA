/**
 * The Data tab's table (pyDEA's TableFrameWithInputOutputBox and
 * NavigationForTableFrame): one page of rows at a time, editable cells,
 * zero and invalid values highlighted, and above each column a "Use as"
 * list to make it an input, an output or the categorical variable. The
 * boxes that select rows and columns for removal are shown only while the
 * "Add or remove rows and columns" panel is open. The table holds no state of its own beyond the page and the
 * selection: the controller owns the grid and is told about every edit.
 */
import { shortList } from '../io/read-data.ts';
import { cellsFromText, needsComma } from './clipboard.ts';
import { el, numberClass } from './dom.ts';
import { cell, cellKind, columnProblem, headerProblem, isUnnamed, letterOf, markedProblem, pageCount, tableRow } from './grid.ts';
import type { Grid } from './grid.ts';
import type { ColumnUse } from './settings.ts';

export interface TableEvents {
  cell(row: number, column: number, text: string): void;
  name(row: number, text: string): void;
  header(column: number, text: string): void;
  dmuHeader(text: string): void;
  role(column: number, role: ColumnUse | null): void;
  /** Adds an empty row at the end, and draws the table. */
  addRow(): void;
  /** Several cells pasted from this row (-1 for the headings) and column (-1 for the DMU names) on. */
  paste(row: number, column: number, cells: string[][]): void;
}

/** A few words for the column's problem, under its "Use as" list; the full text is its tooltip and description. */
function shortProblem(problem: string): string {
  if (problem === 'The column has no data') return 'no data';
  if (problem === 'A category needs a name') return 'no heading';
  return problem.startsWith('The column has') ? 'check its cells' : 'check its name';
}

/** Why a chosen column stops the run: in a few words under its "Use as" list, and in full as a tooltip. */
function stopText(grid: Grid, c: number, marked: 'heading' | 'cells'): { short: string; full: string } {
  if (marked === 'cells') return { short: 'check its cells', full: 'This column is chosen and has a value that can\'t be used, so a run stops' };
  const short = (grid.categories[c] ?? '').trim() === '' ? 'no heading' : 'check its name';
  return { short, full: 'This column is chosen and its heading can\'t be used, so a run stops' };
}

/** Whether a column has neither a heading nor data, so that there is nothing to say about it. */
function isUnused(grid: Grid, c: number): boolean {
  return (grid.categories[c] ?? '').trim() === '' && grid.rows.every((_, r) => cell(grid, r, c).trim() === '');
}

/** The note below a column's "Use as" list, if it can't be used or stops the run. */
function problemNote(grid: Grid, c: number, role: ColumnUse | null): string | null {
  const marked = markedProblem(grid, c, role);
  if (marked) return `Run stops: ${stopText(grid, c, marked).short}`;
  const problem = role ? null : columnProblem(grid, c);
  return problem && !isUnused(grid, c) ? `Can't use: ${shortProblem(problem)}` : null;
}

/** Why a column can't be used: the note below its "Use as" list. */
export interface Unusable {
  /** The column is chosen, so a run stops. */
  stops: boolean;
  reason: string;
  /** What a message calls the column. */
  name: string;
}

/** Why a column can't be used, or null if it can, or is only empty. */
export function unusable(grid: Grid, c: number, role: ColumnUse | null): Unusable | null {
  const marked = markedProblem(grid, c, role);
  const problem = role ? null : columnProblem(grid, c);
  const reason = marked ? stopText(grid, c, marked).short : problem && shortProblem(problem);
  if (!reason || reason === 'no data' || isUnused(grid, c)) return null;
  // a heading that can't be used is no name for the column
  const name = reason === 'check its cells' ? grid.categories[c]!.trim() : letterOf(grid, c);
  return { stops: marked !== null, reason, name };
}

const PLURAL: Record<string, string> = { 'check its cells': 'check their cells', 'check its name': 'check their names', 'no heading': 'no headings' };

/** What the status says of columns that became unusable: a sentence for each reason, those that stop the run first. */
export function describeUnusable(columns: readonly Unusable[]): string {
  const sentences: string[] = [];
  for (const stops of [true, false]) {
    const group = columns.filter((column) => column.stops === stops);
    for (const reason of new Set(group.map((column) => column.reason))) {
      const names = group.filter((column) => column.reason === reason).map(({ name }) => name);
      sentences.push(
        names.length === 1
          ? `Column ${names[0]} ${stops ? 'stops the run' : "can't be used"}: ${reason}.`
          : `Columns ${shortList(names)} ${stops ? 'stop the run' : "can't be used"}: ${PLURAL[reason] ?? reason}.`,
      );
    }
  }
  return sentences.join(' ');
}

const KIND_TITLE = { zero: 'Zero value', invalid: 'Negative or not a number', valid: '', empty: '' };

export class DataTable {
  page = 1;
  pageSize = 50;
  readonly selectedRows = new Set<number>();
  readonly selectedColumns = new Set<number>();
  private grid!: Grid;
  private roles: (ColumnUse | null)[] = [];

  private readonly wrap: HTMLElement;
  private readonly pager: HTMLElement;
  private readonly events: TableEvents;
  /** The fixed headings cover the top of the box: a cell that gets the focus is scrolled clear of them. Their height changes with the boxes and notes in them. */
  private readonly headingsResized = new ResizeObserver(() => {
    const height = this.wrap.querySelector('thead')?.getBoundingClientRect().height;
    // not while the tab is hidden. A little more than the headings: WebKit brings only the text of a cell in view, not its edge
    if (height) this.wrap.style.scrollPaddingTop = `${height + 8}px`;
  });

  constructor(wrap: HTMLElement, pager: HTMLElement, events: TableEvents) {
    this.wrap = wrap;
    this.pager = pager;
    this.events = events;
    wrap.addEventListener('input', (event) => this.onInput(event));
    wrap.addEventListener('change', (event) => this.onChange(event));
    wrap.addEventListener('keydown', (event) => this.onKeydown(event));
    wrap.addEventListener('paste', (event) => this.onPaste(event));
  }

  private get pages(): number {
    return pageCount(this.grid.rows.length, this.pageSize);
  }

  /** Draws the current page of the grid. */
  render(grid: Grid, roles: (ColumnUse | null)[]): void {
    this.grid = grid;
    this.roles = roles;
    this.page = Math.min(Math.max(this.page, 1), this.pages);
    for (const r of [...this.selectedRows]) if (r >= grid.rows.length) this.selectedRows.delete(r);
    for (const c of [...this.selectedColumns]) if (c >= grid.categories.length) this.selectedColumns.delete(c);

    const columns = grid.categories.length;
    const start = (this.page - 1) * this.pageSize;
    const end = Math.min(start + this.pageSize, grid.rows.length);
    const allOnPage = end > start && Array.from({ length: end - start }, (_, i) => start + i).every((r) => this.selectedRows.has(r));
    const selectAll = el('input', { type: 'checkbox', 'data-kind': 'select-page', checked: allOnPage, 'aria-label': 'Select all rows on this page for removal' });
    const selects = el(
      'tr',
      { className: 'column-select select-ui' },
      el('td', { className: 'select-col' }),
      el('th', { scope: 'row', className: 'corner' }, 'Select columns to remove'),
    );
    const controls = el(
      'tr',
      { className: 'column-controls' },
      el('td', { className: 'select-col select-ui' }),
      el('th', { scope: 'row', className: 'corner', id: 'use-as-label' }, 'Use column as'),
    );
    const headers = el('tr', { className: 'headers' });
    headers.append(
      el('th', { scope: 'col', className: 'select-col select-ui' }, el('label', { className: 'select-all' }, selectAll, el('span', {}, 'All'))),
      el('th', { scope: 'col' }, this.textInput('dmu-header', grid.dmuHeader, 'Header of the DMU column', { 'data-kind': 'dmu-header' })),
    );
    for (let c = 0; c < columns; c++) {
      selects.append(el('td', { 'data-column': c }, this.selectControl(c)));
      controls.append(el('td', { 'data-column': c }, ...this.roleControl(c)));
      headers.append(this.headerCell(c));
    }
    const body = el('tbody');
    for (let r = start; r < end; r++) body.append(this.row(r));
    const table = el(
      'table',
      { className: 'data', 'aria-describedby': 'table-legend', 'aria-rowcount': grid.rows.length + 3 },
      el('caption', { className: 'visually-hidden' }, `Data table, rows ${tableRow(start)} to ${tableRow(end - 1)}; ${grid.rows.length} rows of data`),
      el('thead', {}, selects, controls, headers),
      body,
    );
    this.wrap.replaceChildren(table);
    this.headingsResized.disconnect();
    this.headingsResized.observe(table.tHead!);
    this.renderPager();
  }

  /** The whole table as text, for printing: the rows of all pages, without the boxes that select them. */
  printed(): HTMLTableElement {
    const { grid, roles } = this;
    const uses = grid.categories.map((_, c) => {
      const role = roles[c] ?? null;
      const use = role ? role[0]!.toUpperCase() + role.slice(1) : 'Not used';
      const note = problemNote(grid, c, role);
      return el('td', { className: 'num' }, note ? `${use} (${note[0]!.toLowerCase()}${note.slice(1)})` : use);
    });
    const headings = grid.categories.map((name, c) => {
      const letter = grid.fileLetters?.[c];
      return el('th', { scope: 'col', className: 'num' }, name || (letter ? `Column ${letter}` : ''));
    });
    const body = el('tbody');
    grid.rows.forEach((row, r) => {
      const cells = grid.categories.map((_, c) => el('td', { className: numberClass(cell(grid, r, c)) }, cell(grid, r, c)));
      body.append(el('tr', {}, el('th', { scope: 'row' }, row.name), ...cells));
    });
    const head = el('thead', {}, el('tr', {}, el('th', { scope: 'row' }, 'Use column as'), ...uses), el('tr', {}, el('th', { scope: 'col' }, grid.dmuHeader), ...headings));
    return el('table', { className: 'sheet' }, head, body);
  }

  private textInput(id: string | undefined, value: string, label: string, attributes: Record<string, string | number> = {}): HTMLInputElement {
    return el('input', { type: 'text', id, value, 'aria-label': label, autocomplete: 'off', spellcheck: 'false', ...attributes });
  }

  private categoryLabel(c: number): string {
    return this.grid.categories[c]?.trim() || `column ${letterOf(this.grid, c)}`;
  }

  private headerCell(c: number): HTMLTableCellElement {
    // a column loaded without a header is told apart by the letter the warning gives it
    const letter = this.grid.fileLetters?.[c];
    const label = `Name of category in column ${c + 1} (column ${letterOf(this.grid, c)}${letter ? ' of the file' : ''})`;
    const input = this.textInput(undefined, this.grid.categories[c] ?? '', label, { 'data-kind': 'header', 'data-column': c });
    if (letter) input.placeholder = `Column ${letter}`;
    const th = el('th', { scope: 'col', 'data-column': c }, input);
    this.markHeader(th, input, c);
    return th;
  }

  /** Marks a header that is not a valid name, and the header of a chosen column that stops the run. */
  private markHeader(th: HTMLElement, input: HTMLInputElement, c: number): void {
    // an empty header of an empty column is just an unused column
    const problem = (this.grid.categories[c] ?? '').trim() === '' ? null : headerProblem(this.grid, c);
    const marked = markedProblem(this.grid, c, this.roles[c] ?? null);
    th.className = marked ? 'invalid' : '';
    input.classList.toggle('invalid', problem !== null);
    input.setAttribute('aria-invalid', String(problem !== null || marked === 'heading'));
    input.title = problem ?? (marked ? stopText(this.grid, c, marked).full : '');
    if (!this.grid.fileLetters?.[c]) input.placeholder = marked === 'heading' ? 'No heading' : '';
  }

  private selectControl(c: number): Node {
    return el(
      'label',
      { className: 'select-column' },
      el('input', { type: 'checkbox', 'data-kind': 'select-column', 'data-column': c, 'aria-label': `Select ${this.categoryLabel(c)} for removal`, checked: this.selectedColumns.has(c) }),
      el('span', { 'aria-hidden': 'true' }, 'Select'),
    );
  }

  /**
   * The "Use as" list of a column: not used, input, output or the categorical
   * variable (pyDEA's In and Out boxes, which exclude each other, and its
   * Categorical list, which offers only columns that are neither).
   */
  private roleControl(c: number): Node[] {
    const label = this.categoryLabel(c);
    const problem = columnProblem(this.grid, c);
    const role = this.roles[c] ?? null;
    const marked = markedProblem(this.grid, c, role);
    const stop = marked && stopText(this.grid, c, marked);
    // a chosen column's list stays usable, so that the column can always be unticked
    const unusable = role ? null : problem;
    const note = stop || unusable;
    // the parameters separate inputs and outputs with ; so a name with one can only be categorical
    const semicolon = (this.grid.categories[c] ?? '').includes(';');
    const option = (value: string, text: string) =>
      el('option', { value, selected: (role ?? '') === value, disabled: semicolon && (value === 'input' || value === 'output') }, text);
    const select = el(
      'select',
      {
        'data-kind': 'role',
        'data-column': c,
        disabled: unusable !== null,
        className: role ? `role ${role}` : 'role',
        'aria-label': `Use ${label} as`,
        'aria-describedby': note ? `problem-${c}` : undefined,
        title: stop ? stop.full : (unusable ?? ''),
      },
      option('', 'Not used'),
      option('input', 'Input'),
      option('output', 'Output'),
      option('categorical', 'Categorical'),
    );
    const nodes: Node[] = [select];
    // the reason is visible, not only in a tooltip
    const text = problemNote(this.grid, c, role);
    if (text) nodes.push(el('span', { id: `problem-${c}`, className: 'column-problem', title: stop?.full ?? unusable! }, text));
    else if (unusable) nodes.push(el('span', { id: `problem-${c}`, className: 'visually-hidden' }, unusable));
    return nodes;
  }

  private row(r: number): HTMLTableRowElement {
    const row = this.grid.rows[r]!;
    // aria-rowindex counts the three header rows; the text is the number to read out
    const tr = el('tr', { 'aria-rowindex': r + 4, 'aria-rowindextext': tableRow(r) });
    const name = row.name || `row ${tableRow(r)}`;
    const nameInput = this.textInput(undefined, row.name, `DMU name, row ${tableRow(r)}`, { 'data-kind': 'name', 'data-row': r });
    const th = el('th', { scope: 'row' }, nameInput);
    this.markName(th, nameInput, r);
    tr.append(
      el('td', { className: 'select-col select-ui' }, el('input', { type: 'checkbox', 'data-kind': 'select-row', 'data-row': r, 'aria-label': `Select ${name} for removal`, checked: this.selectedRows.has(r) })),
      th,
    );
    for (let c = 0; c < this.grid.categories.length; c++) {
      const text = cell(this.grid, r, c);
      const input = this.textInput(undefined, text, `${name}, ${this.categoryLabel(c)}`, { 'data-kind': 'cell', 'data-row': r, 'data-column': c, inputmode: 'decimal' });
      const td = el('td', {}, input);
      this.markCell(td, input, text);
      tr.append(td);
    }
    return tr;
  }

  private markCell(td: HTMLElement, input: HTMLInputElement, text: string): void {
    const kind = cellKind(text);
    // an empty cell is a missing value, not an invalid one
    td.className = kind === 'zero' || kind === 'invalid' ? kind : '';
    input.setAttribute('aria-invalid', String(kind === 'invalid'));
    input.title = KIND_TITLE[kind];
  }

  /** Marks an empty DMU name in a row with values, in words too: an empty cell has no text to show red. */
  private markName(th: HTMLElement, input: HTMLInputElement, r: number): void {
    const unnamed = isUnnamed(this.grid, r);
    th.className = unnamed ? 'invalid' : '';
    input.setAttribute('aria-invalid', String(unnamed));
    input.title = unnamed ? 'This row has values but no DMU name' : '';
    input.placeholder = unnamed ? 'No name' : '';
  }

  /** Updates the boxes and marks above the columns after the data changed (pyDEA's change_state_based_on_data). */
  refreshColumns(roles: (ColumnUse | null)[]): void {
    this.roles = roles;
    for (let c = 0; c < this.grid.categories.length; c++) {
      const controls = this.wrap.querySelector<HTMLElement>(`tr.column-controls td[data-column="${c}"]`);
      controls?.replaceChildren(...this.roleControl(c));
      const select = this.wrap.querySelector<HTMLElement>(`tr.column-select td[data-column="${c}"]`);
      select?.replaceChildren(this.selectControl(c));
      const header = this.wrap.querySelector<HTMLInputElement>(`input[data-kind="header"][data-column="${c}"]`);
      if (header) this.markHeader(header.parentElement!, header, c);
    }
    // a cell, a name or a header can change whether a name is marked
    for (const name of this.wrap.querySelectorAll<HTMLInputElement>('input[data-kind="name"]')) {
      this.markName(name.parentElement!, name, Number(name.dataset.row));
    }
  }

  private onInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const kind = input.dataset.kind;
    const row = Number(input.dataset.row);
    const column = Number(input.dataset.column);
    if (kind === 'cell') {
      this.markCell(input.parentElement!, input, input.value);
      this.events.cell(row, column, input.value);
    } else if (kind === 'name') this.events.name(row, input.value);
    else if (kind === 'header') this.events.header(column, input.value);
    else if (kind === 'dmu-header') this.events.dmuHeader(input.value);
  }

  private onChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    const kind = input.dataset.kind;
    if (kind === 'select-row') {
      const r = Number(input.dataset.row);
      if (input.checked) this.selectedRows.add(r);
      else this.selectedRows.delete(r);
      this.syncSelectAll();
    } else if (kind === 'select-page') {
      for (const box of this.wrap.querySelectorAll<HTMLInputElement>('input[data-kind="select-row"]')) {
        box.checked = input.checked;
        if (input.checked) this.selectedRows.add(Number(box.dataset.row));
        else this.selectedRows.delete(Number(box.dataset.row));
      }
    } else if (kind === 'select-column') {
      const c = Number(input.dataset.column);
      if (input.checked) this.selectedColumns.add(c);
      else this.selectedColumns.delete(c);
    } else if (kind === 'role') {
      const column = Number(input.dataset.column);
      this.events.role(column, (input.value || null) as ColumnUse | null);
      // the controls are redrawn: keep the keyboard focus on this column's list,
      // or on its heading if the list is now unavailable
      if (!input.isConnected) {
        const list = this.wrap.querySelector<HTMLSelectElement>(`select[data-kind="role"][data-column="${column}"]`);
        if (list?.disabled) this.wrap.querySelector<HTMLInputElement>(`input[data-kind="header"][data-column="${column}"]`)?.focus();
        else list?.focus();
      }
    }
  }

  private syncSelectAll(): void {
    const boxes = [...this.wrap.querySelectorAll<HTMLInputElement>('input[data-kind="select-row"]')];
    const all = this.wrap.querySelector<HTMLInputElement>('input[data-kind="select-page"]');
    if (all) all.checked = boxes.length > 0 && boxes.every((b) => b.checked);
  }

  /**
   * Several cells go to the controller, and so does one that replaces all of a
   * value and has a comma to read. Any other the browser pastes itself, into
   * the text of the cell.
   */
  private onPaste(event: ClipboardEvent): void {
    const input = event.target as HTMLInputElement;
    const { kind, row, column } = input.dataset;
    if (!kind || !['cell', 'name', 'header', 'dmu-header'].includes(kind)) return;
    const cells = cellsFromText(event.clipboardData?.getData('text/plain') ?? '');
    if (cells.length < 2 && (cells[0]?.length ?? 0) < 2) {
      const replacesAll = input.selectionStart === 0 && input.selectionEnd === input.value.length;
      if (kind !== 'cell' || !replacesAll || !needsComma(cells[0]?.[0] ?? '')) return;
    }
    event.preventDefault();
    this.events.paste(Number(row ?? -1), Number(column ?? -1), cells);
  }

  /** Puts the cursor in a cell, a name (column -1) or a heading (row -1), on its page. */
  focusCell(row: number, column: number): void {
    const page = Math.floor(row / this.pageSize) + 1;
    if (row >= 0 && page !== this.page) this.goTo(page);
    const kind = row < 0 ? (column < 0 ? 'dmu-header' : 'header') : column < 0 ? 'name' : 'cell';
    const place = `${row < 0 ? '' : `[data-row="${row}"]`}${column < 0 ? '' : `[data-column="${column}"]`}`;
    this.wrap.querySelector<HTMLInputElement>(`input[data-kind="${kind}"]${place}`)?.focus();
  }

  /** Up and down arrows (and Enter) move between rows of the same column, as in a spreadsheet. Enter in the last row adds one. */
  private onKeydown(event: KeyboardEvent): void {
    const input = event.target as HTMLInputElement;
    if (input.type !== 'text' || !['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key)) return;
    const cellElement = input.closest('td, th')!;
    const tr = cellElement.parentElement as HTMLTableRowElement;
    const index = [...tr.children].indexOf(cellElement);
    const up = event.key === 'ArrowUp' || (event.key === 'Enter' && event.shiftKey);
    const next = (up ? tr.previousElementSibling : tr.nextElementSibling) as HTMLTableRowElement | null;
    const target = next?.children[index]?.querySelector<HTMLInputElement>('input[type="text"]');
    if (target) {
      event.preventDefault();
      target.focus();
      target.select();
    } else if (!up && tr.parentElement?.tagName === 'TBODY') {
      const last = this.page === this.pages;
      // a key held down repeats, and would add row after row
      if (last && (event.key !== 'Enter' || event.repeat)) return;
      event.preventDefault();
      if (last) this.events.addRow();
      // the new row can be the first of a new page
      const nextPage = this.page < this.pages;
      if (nextPage) this.goTo(this.page + 1);
      this.wrap.querySelector<HTMLInputElement>(`tbody tr:${nextPage ? 'first' : 'last'}-child > :nth-child(${index + 1}) input[type="text"]`)?.focus();
    }
  }

  goTo(page: number): void {
    // rows are selected on one page at a time, so Remove deletes only rows the user can see
    this.selectedRows.clear();
    this.page = Math.min(Math.max(1, Math.trunc(page) || 1), this.pages);
    this.render(this.grid, this.roles);
  }

  private renderPager(): void {
    const pages = this.pages;
    const first = el('button', { type: 'button', disabled: this.page === 1, 'aria-label': 'Previous page' }, '«');
    const last = el('button', { type: 'button', disabled: this.page === pages, 'aria-label': 'Next page' }, '»');
    const pageInput = el('input', { type: 'number', min: 1, max: pages, value: this.page, id: 'data-page', inputmode: 'numeric' });
    const size = el('select', { id: 'data-page-size' });
    for (const n of [25, 50, 100, 200]) size.append(el('option', { value: n, selected: n === this.pageSize }, String(n)));
    first.addEventListener('click', () => this.goTo(this.page - 1));
    last.addEventListener('click', () => this.goTo(this.page + 1));
    pageInput.addEventListener('change', () => this.goTo(Number(pageInput.value)));
    size.addEventListener('change', () => {
      const firstRow = (this.page - 1) * this.pageSize;
      this.pageSize = Number(size.value);
      this.selectedRows.clear();
      this.page = Math.floor(firstRow / this.pageSize) + 1;
      this.render(this.grid, this.roles);
    });
    this.pager.replaceChildren(
      first,
      el('label', { for: 'data-page' }, 'Go to page'),
      pageInput,
      el('span', {}, `of ${pages}`),
      last,
      el('label', { for: 'data-page-size' }, 'Rows per page'),
      size,
      el('span', { className: 'muted' }, `${this.grid.rows.length} rows`),
    );
  }
}
