/**
 * The Solution tab: one tab per output sheet, as pyDEA's solution notebook
 * has (gui_modules/solution_frame_gui.py). Values are shown as pyDEA shows
 * them, numbers with six decimals and text as it is, without the csv files'
 * quotes and formula guard. Long sheets are shown in pages.
 */
import { formatData, sheetCells } from '../io/index.ts';
import type { OutputSheet } from '../io/index.ts';
import { el, setUpTabs } from './dom.ts';
import { pageCount } from './grid.ts';

const ROWS_PER_PAGE = 200;

interface SheetTable {
  rows: (string | undefined)[][];
  width: number;
}

function sheetTable(sheet: OutputSheet): SheetTable {
  const cells = sheetCells(sheet);
  let rowCount = 0;
  let width = 0;
  for (const [r, row] of cells) {
    rowCount = Math.max(rowCount, r + 1);
    for (const c of row.keys()) width = Math.max(width, c + 1);
  }
  const rows: (string | undefined)[][] = Array.from({ length: rowCount }, (_, r) => {
    const row = cells.get(r);
    return Array.from({ length: width }, (_, c) => {
      const value = row?.get(c);
      return value === undefined ? undefined : formatData(value);
    });
  });
  return { rows, width };
}

const NUMBER = /^-?(\d+\.\d+|inf)$|^nan$/;

function renderPage(table: SheetTable, sheetName: string, page: number): HTMLTableElement {
  const start = (page - 1) * ROWS_PER_PAGE;
  const body = el('tbody');
  for (const row of table.rows.slice(start, start + ROWS_PER_PAGE)) {
    const tr = el('tr');
    for (const value of row) {
      tr.append(el('td', { className: value !== undefined && NUMBER.test(value) ? 'num' : undefined }, value ?? ''));
    }
    body.append(tr);
  }
  return el('table', { className: 'sheet' }, el('caption', { className: 'visually-hidden' }, `Sheet ${sheetName}`), body);
}

export function renderSolution(container: HTMLElement, sheets: readonly OutputSheet[]): void {
  if (!sheets.length) {
    container.replaceChildren(el('p', { className: 'muted' }, 'Run a model to see its solution here.'));
    return;
  }
  const tablist = el('div', { className: 'tabs sheet-tabs', role: 'tablist', 'aria-label': 'Solution sheets' });
  const panels: HTMLElement[] = [];
  sheets.forEach((sheet, i) => {
    const tabId = `sheet-tab-${i}`;
    const panelId = `sheet-panel-${i}`;
    tablist.append(
      el('button', { type: 'button', role: 'tab', id: tabId, 'aria-controls': panelId, 'aria-selected': String(i === 0), tabindex: i === 0 ? 0 : -1 }, sheet.name),
    );
    const panel = el('div', { role: 'tabpanel', id: panelId, 'aria-labelledby': tabId, hidden: i !== 0, tabindex: 0, className: 'sheet-panel' });
    let table: SheetTable | undefined;
    let page = 1;
    const draw = () => {
      table ??= sheetTable(sheet);
      const pages = pageCount(table.rows.length, ROWS_PER_PAGE);
      const content: Node[] = [el('div', { className: 'table-wrap' }, renderPage(table, sheet.name, page))];
      if (pages > 1) {
        const previous = el('button', { type: 'button', disabled: page === 1 }, 'Previous page');
        const next = el('button', { type: 'button', disabled: page === pages }, 'Next page');
        previous.addEventListener('click', () => ((page = Math.max(1, page - 1)), draw()));
        next.addEventListener('click', () => ((page = Math.min(pages, page + 1)), draw()));
        content.push(el('nav', { className: 'pager', 'aria-label': `${sheet.name} pages` }, previous, el('span', {}, `Page ${page} of ${pages}`), next));
      }
      panel.replaceChildren(...content);
    };
    // draw a sheet when it is first shown: a large run has big sheets
    (panel as HTMLElement & { draw?: () => void }).draw = draw;
    panels.push(panel);
  });
  container.replaceChildren(tablist, ...panels);
  const drawIfNeeded = (tab: HTMLElement) => {
    const panel = document.getElementById(tab.getAttribute('aria-controls')!) as (HTMLElement & { draw?: () => void; drawn?: boolean }) | null;
    if (panel && !panel.drawn) {
      panel.drawn = true;
      panel.draw?.();
    }
  };
  setUpTabs(tablist, drawIfNeeded);
  drawIfNeeded(tablist.querySelector<HTMLElement>('[role="tab"]')!);
}
