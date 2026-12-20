/**
 * The Data tab's table (pyDEA's TableFrameWithInputOutputBox and
 * NavigationForTableFrame): one page of rows at a time, editable cells,
 * zero and invalid values highlighted, and above each column a box to
 * select it for removal and In and Out boxes to use it as an input or
 * output. The table holds no state of its own beyond the page and the
 * selection: the controller owns the grid and is told about every edit.
 */
import { el } from './dom.ts';
import { cell, cellKind, columnProblem, headerProblem, pageCount } from './grid.ts';
import type { Grid } from './grid.ts';
import type { Role } from './settings.ts';

export interface TableEvents {
  cell(row: number, column: number, text: string): void;
  name(row: number, text: string): void;
  header(column: number, text: string): void;
  dmuHeader(text: string): void;
  role(column: number, role: Role | null): void;
}

const KIND_TITLE = { zero: 'Zero value', invalid: 'Negative, empty or not a number', valid: '', empty: '' };

export class DataTable {
  page = 1;
  pageSize = 50;
  readonly selectedRows = new Set<number>();
  readonly selectedColumns = new Set<number>();
  private grid!: Grid;
  private roles: (Role | null)[] = [];

  private readonly wrap: HTMLElement;
  private readonly pager: HTMLElement;
  private readonly events: TableEvents;

  constructor(wrap: HTMLElement, pager: HTMLElement, events: TableEvents) {
    this.wrap = wrap;
    this.pager = pager;
    this.events = events;
    wrap.addEventListener('input', (event) => this.onInput(event));
    wrap.addEventListener('change', (event) => this.onChange(event));
    wrap.addEventListener('keydown', (event) => this.onKeydown(event));
  }

  private get pages(): number {
    return pageCount(this.grid.rows.length, this.pageSize);
  }

  /** Draws the current page of the grid. */
  render(grid: Grid, roles: (Role | null)[]): void {
    this.grid = grid;
    this.roles = roles;
    this.page = Math.min(Math.max(this.page, 1), this.pages);
    for (const r of [...this.selectedRows]) if (r >= grid.rows.length) this.selectedRows.delete(r);
    for (const c of [...this.selectedColumns]) if (c >= grid.categories.length) this.selectedColumns.delete(c);

    const columns = grid.categories.length;
    const controls = el('tr', { className: 'column-controls' }, el('td', {}), el('td', { className: 'corner' }, el('span', { className: 'visually-hidden' }, 'Column options')));
    const headers = el('tr', { className: 'headers' });
    headers.append(
      el('th', { scope: 'col', className: 'select-col' }, el('span', { className: 'visually-hidden' }, 'Select row')),
      el('th', { scope: 'col' }, this.textInput('dmu-header', grid.dmuHeader, 'Header of the DMU column', { 'data-kind': 'dmu-header' })),
    );
    for (let c = 0; c < columns; c++) {
      controls.append(el('td', { 'data-column': c }, ...this.columnControls(c)));
      headers.append(el('th', { scope: 'col', 'data-column': c }, this.headerInput(c)));
    }
    const body = el('tbody');
    const start = (this.page - 1) * this.pageSize;
    const end = Math.min(start + this.pageSize, grid.rows.length);
    for (let r = start; r < end; r++) body.append(this.row(r));
    const table = el(
      'table',
      { className: 'data', 'aria-describedby': 'table-legend', 'aria-rowcount': grid.rows.length + 2 },
      el('caption', { className: 'visually-hidden' }, `Data table, rows ${start + 1} to ${end} of ${grid.rows.length}`),
      el('thead', {}, controls, headers),
      body,
    );
    this.wrap.replaceChildren(table);
    this.renderPager();
  }

  private textInput(id: string | undefined, value: string, label: string, attributes: Record<string, string | number> = {}): HTMLInputElement {
    return el('input', { type: 'text', id, value, 'aria-label': label, autocomplete: 'off', spellcheck: 'false', ...attributes });
  }

  private categoryLabel(c: number): string {
    return this.grid.categories[c]?.trim() || `column ${c + 1}`;
  }

  private headerInput(c: number): HTMLInputElement {
    const input = this.textInput(undefined, this.grid.categories[c] ?? '', `Name of category in column ${c + 1}`, { 'data-kind': 'header', 'data-column': c });
    this.markHeader(input, c);
    return input;
  }

  private markHeader(input: HTMLInputElement, c: number): void {
    // an empty header of an empty column is just an unused column
    const problem = (this.grid.categories[c] ?? '').trim() === '' ? null : headerProblem(this.grid, c);
    input.classList.toggle('invalid', problem !== null);
    input.setAttribute('aria-invalid', String(problem !== null));
    input.title = problem ?? '';
  }

  private columnControls(c: number): Node[] {
    const label = this.categoryLabel(c);
    const problem = columnProblem(this.grid, c);
    const role = this.roles[c] ?? null;
    const remove = el('input', { type: 'checkbox', 'data-kind': 'select-column', 'data-column': c, 'aria-label': `Select ${label} for removal`, checked: this.selectedColumns.has(c) });
    const box = (value: Role, text: string) =>
      el(
        'label',
        { className: 'role', title: problem ?? '' },
        el('input', {
          type: 'checkbox',
          'data-kind': 'role',
          'data-role': value,
          'data-column': c,
          checked: role === value,
          disabled: problem !== null,
          'aria-label': `Use ${label} as ${value === 'input' ? 'an input' : 'an output'}`,
          'aria-describedby': problem ? `problem-${c}` : undefined,
        }),
        text,
      );
    const nodes: Node[] = [remove, box('input', 'In'), box('output', 'Out')];
    if (problem) nodes.push(el('span', { id: `problem-${c}`, className: 'visually-hidden' }, problem));
    return nodes;
  }

  private row(r: number): HTMLTableRowElement {
    const row = this.grid.rows[r]!;
    const tr = el('tr', { 'aria-rowindex': r + 3 });
    const name = row.name || `row ${r + 1}`;
    tr.append(
      el('td', { className: 'select-col' }, el('input', { type: 'checkbox', 'data-kind': 'select-row', 'data-row': r, 'aria-label': `Select ${name} for removal`, checked: this.selectedRows.has(r) })),
      el('th', { scope: 'row' }, this.textInput(undefined, row.name, `DMU name, row ${r + 1}`, { 'data-kind': 'name', 'data-row': r })),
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
    // an empty cell counts as invalid only in a row that holds data
    const shown = kind === 'empty' ? 'empty' : kind;
    td.className = shown === 'zero' || shown === 'invalid' ? shown : '';
    input.setAttribute('aria-invalid', String(shown === 'invalid'));
    input.title = KIND_TITLE[shown];
  }

  /** Updates the boxes and marks above the columns after the data changed (pyDEA's change_state_based_on_data). */
  refreshColumns(roles: (Role | null)[]): void {
    this.roles = roles;
    for (let c = 0; c < this.grid.categories.length; c++) {
      const controls = this.wrap.querySelector<HTMLElement>(`tr.column-controls td[data-column="${c}"]`);
      controls?.replaceChildren(...this.columnControls(c));
      const header = this.wrap.querySelector<HTMLInputElement>(`input[data-kind="header"][data-column="${c}"]`);
      if (header) this.markHeader(header, c);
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
    } else if (kind === 'select-column') {
      const c = Number(input.dataset.column);
      if (input.checked) this.selectedColumns.add(c);
      else this.selectedColumns.delete(c);
    } else if (kind === 'role') {
      const role = input.dataset.role as Role;
      const column = Number(input.dataset.column);
      this.events.role(column, input.checked ? role : null);
      // the boxes are redrawn: keep the keyboard focus on this one
      if (!input.isConnected) this.wrap.querySelector<HTMLInputElement>(`input[data-kind="role"][data-column="${column}"][data-role="${role}"]`)?.focus();
    }
  }

  /** Up and down arrows (and Enter) move between rows of the same column, as in a spreadsheet. */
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
    } else if (!up && event.key !== 'ArrowUp' && this.page < this.pages && tr.parentElement?.tagName === 'TBODY') {
      event.preventDefault();
      this.goTo(this.page + 1);
      this.wrap.querySelector<HTMLInputElement>(`tbody tr:first-child > :nth-child(${index + 1}) input[type="text"]`)?.focus();
    }
  }

  goTo(page: number): void {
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
