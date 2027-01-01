/**
 * The Solution tab: one tab per output sheet, as pyDEA's solution notebook
 * has (gui_modules/solution_frame_gui.py), but with the scores of all models
 * side by side, and one model at a time on the other tabs. The tables come
 * from screen-tables.ts; nothing here reads the sheets. Long tables are
 * shown in pages.
 */
import type { OutputSheet, SheetSection } from '../io/index.ts';
import { columnBlocks, el, numberClass, setUpTabs } from './dom.ts';
import { pageCount } from './grid.ts';
import { efficiencyTable, modelLabel, modelTable, parametersTable, screenTabs, screenText, STATUS_MEANINGS } from './screen-tables.ts';
import type { ScreenCell, ScreenHeading, ScreenTab, ScreenTable } from './screen-tables.ts';

const ROWS_PER_PAGE = 200;
const NO_SOLUTION = 'Run a model to see its solution here.';

function headingCell({ text, span, numeric }: ScreenHeading, scope: 'col' | 'colgroup'): HTMLTableCellElement {
  const attributes = { colspan: span > 1 ? span : undefined, className: numeric ? 'num' : undefined };
  // an empty heading is no heading to a screen reader
  return text ? el('th', { scope, ...attributes }, text) : el('td', attributes);
}

function bodyCell(cell: ScreenCell | null, column: number, numeric: boolean): HTMLTableCellElement {
  const text = cell ? screenText(cell) : '';
  // on the Targets sheet, a DMU's score is below its name
  if (column === 0 && cell && (cell.kind === 'name' || typeof cell.value === 'string')) return el('th', { scope: 'row' }, text);
  return el('td', { className: numeric ? numberClass(text) : undefined }, text);
}

/** The table with its rows from `from` up to, but not including, `to`. */
function drawRows(table: ScreenTable, from: number, to: number): HTMLTableElement {
  const rows = table.rows.slice(from, to);
  // not the name of the table, which its box has: a screen reader would say it twice
  const caption = `Rows ${from + 1} to ${from + rows.length} of ${table.rows.length}`;
  const head = el('thead');
  table.headings.forEach((row, i) => {
    const scope = i < table.headings.length - 1 ? 'colgroup' : 'col';
    head.append(el('tr', {}, ...row.map((heading) => headingCell(heading, scope))));
  });
  // a heading over several columns is linked to them only through their group
  const groups = table.headings.length > 1 ? table.headings[0]!.map(({ span }) => el('colgroup', { span })) : [];
  const numeric = table.headings.at(-1)?.map((heading) => heading.numeric) ?? [];
  const body = el('tbody');
  for (const row of rows) body.append(el('tr', {}, ...row.map((cell, c) => bodyCell(cell, c, numeric[c] ?? false))));
  return el('table', { className: 'sheet' }, el('caption', { className: 'visually-hidden' }, caption), ...groups, head, body);
}

const drawNotes = (table: ScreenTable): Node[] => table.notes.map((note) => el('p', { className: 'sheet-note' }, note));

/** What the status words in the table mean, if it has any. */
function drawMeanings(table: ScreenTable): Node[] {
  if (!table.statuses.length) return [];
  const lines = table.statuses.map((status) => el('p', {}, el('strong', {}, `${status}: `), STATUS_MEANINGS[status] ?? ''));
  return [el('div', { className: 'status-meanings' }, ...lines)];
}

/** The table in its box, with its notes above it, and the pages and the meanings of its status words below. */
function drawTable(table: ScreenTable, label: string, name: string): Node[] {
  const notes = drawNotes(table);
  // focusable, so that the arrow keys scroll it in every browser
  const box = el('div', { className: 'table-wrap', role: 'region', 'aria-label': name, tabindex: 0 });
  const content: Node[] = [box];
  const pages = pageCount(table.rows.length, ROWS_PER_PAGE);
  let page = 1;
  const previous = el('button', { type: 'button' }, 'Previous page');
  const next = el('button', { type: 'button' }, 'Next page');
  const position = el('span');
  const draw = () => {
    box.replaceChildren(...notes, drawRows(table, (page - 1) * ROWS_PER_PAGE, page * ROWS_PER_PAGE));
    box.scrollTop = 0;
    previous.disabled = page === 1;
    next.disabled = page === pages;
    position.textContent = `Page ${page} of ${pages}`;
  };
  previous.addEventListener('click', () => ((page = Math.max(1, page - 1)), draw()));
  next.addEventListener('click', () => ((page = Math.min(pages, page + 1)), draw()));
  draw();
  if (pages > 1) content.push(el('nav', { className: 'pager', 'aria-label': `${label} pages` }, previous, position, next));
  content.push(...drawMeanings(table));
  return content;
}

/** The sheets on the page, so that they aren't drawn again when only their saving changed. */
let shown: readonly OutputSheet[] | undefined;

/** The open tab's table, and its tab and model in words. */
let open: { table: ScreenTable; title: string } | null = null;

/** The table on the open tab, with the rows of all its pages; null without a solution. */
export const openTable = (): ScreenTable | null => open?.table ?? null;

/** The open tab for printing, with its `details` below the title: all rows together, and the chosen model as text. */
export function printedSolution(details: readonly Node[]): Node[] {
  if (!open) return [el('h2', {}, 'Solution'), el('p', {}, NO_SOLUTION)];
  const { table, title } = open;
  return [el('h2', {}, title), ...details, ...drawNotes(table), ...columnBlocks(drawRows(table, 0, table.rows.length)), ...drawMeanings(table)];
}

/** Shows the sheets, with the tab called `label` open if there is one, or else the first. */
export function renderSolution(container: HTMLElement, sheets: readonly OutputSheet[], label?: string): void {
  if (!sheets.length) {
    shown = undefined;
    open = null;
    container.replaceChildren(el('p', { className: 'muted' }, NO_SOLUTION));
    return;
  }
  if (sheets === shown) return;
  shown = sheets;

  const tabs = screenTabs(sheets);
  const first = Math.max(0, tabs.findIndex((tab) => tab.label === label));
  const tablist = el('div', { className: 'tabs sheet-tabs', role: 'tablist', 'aria-label': 'Solution sheets' });
  /** The model chosen on any tab; each tab that has it shows it. */
  let chosen: SheetSection | undefined;

  const tableOf = (tab: ScreenTab, model: SheetSection | undefined): ScreenTable => {
    if (tab.sheet === 'EfficiencyScores') return efficiencyTable(sheets);
    const sheet = sheets.find((s) => s.name === tab.sheet)!;
    return model ? modelTable(sheet, model) : parametersTable(sheet);
  };

  const panels = tabs.map((tab, i) => {
    const tabId = `sheet-tab-${i}`;
    const panelId = `sheet-panel-${i}`;
    tablist.append(
      el('button', { type: 'button', role: 'tab', id: tabId, 'aria-controls': panelId, 'aria-selected': String(i === first), tabindex: i === first ? 0 : -1 }, tab.label),
    );
    const panel = el('div', { role: 'tabpanel', id: panelId, 'aria-labelledby': tabId, hidden: i !== first });
    const area = el('div');
    const radios = tab.models.map((model) => {
      const radio = el('input', { type: 'radio', name: `sheet-model-${i}` });
      radio.addEventListener('change', () => {
        chosen = model;
        show();
      });
      return radio;
    });
    if (radios.length > 1) {
      const labels = tab.models.map((model, m) => el('label', {}, radios[m]!, ` ${modelLabel(model)}`));
      panel.append(el('fieldset', { className: 'inline' }, el('legend', {}, 'Model'), el('div', { className: 'model-choice' }, ...labels)));
    }
    panel.append(area);

    let drawn: number | undefined;
    let result: { table: ScreenTable; title: string };
    /** Draws the tab when it is first opened, as a large run has big sheets, and when it has to show another model. */
    const show = () => {
      const same = tab.models.findIndex((model) => model.model === chosen?.model);
      // a second phase has no onion ranks: its first phase is shown
      const firstPhase = tab.models.findIndex((model) => model.orientation === chosen?.orientation && model.returnsToScale === chosen?.returnsToScale);
      const m = Math.max(0, same < 0 ? firstPhase : same);
      if (m === drawn) {
        open = result;
        return;
      }
      drawn = m;
      const model = tab.models[m];
      if (radios[m]) radios[m].checked = true;
      const title = model ? `${tab.label}: ${modelLabel(model)}` : tab.label;
      result = open = { table: tableOf(tab, model), title };
      area.replaceChildren(...drawTable(result.table, tab.label, radios.length > 1 ? title : tab.label));
    };
    return { panel, show };
  });

  container.replaceChildren(tablist, ...panels.map(({ panel }) => panel));
  setUpTabs(tablist, (tab) => panels.find(({ panel }) => panel.id === tab.getAttribute('aria-controls'))?.show());
  panels[first]!.show();
}
