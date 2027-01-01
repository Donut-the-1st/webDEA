/** Small DOM helpers for the page. */

export const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`No element #${id}`);
  return element as T;
};

/** The class of a cell with a number. On paper, one longer than 17 digits and a point wraps, and can't push columns off the page. */
export const numberClass = (text: string): string => (text.length > 18 ? 'num long' : 'num');

type Attributes = Record<string, string | number | boolean | undefined>;

/** Creates an element with attributes (false and undefined are left out) and children. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Attributes = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === false || value === undefined) continue;
    if (name === 'className') element.className = String(value);
    else if (name === 'textContent') element.textContent = String(value);
    else if (value === true) element.setAttribute(name, '');
    else element.setAttribute(name, String(value));
  }
  element.append(...children);
  return element;
}

/** Offers bytes or text as a download; nothing leaves the computer. */
export function download(fileName: string, content: Uint8Array | string, type: string): void {
  const part: BlobPart = typeof content === 'string' ? content : (content as Uint8Array<ArrayBuffer>);
  const url = URL.createObjectURL(new Blob([part], { type }));
  const link = el('a', { href: url, download: fileName });
  document.body.append(link);
  link.click();
  link.remove();
  // some browsers start the download after the click returns
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const MIME = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  zip: 'application/zip',
  text: 'text/plain',
};

/** On an A4 page this many columns of long numbers can still be read. */
const COLUMNS_PER_BLOCK = 8;

/**
 * A table for paper: with many columns, in blocks below each other, each with
 * the first column and its headings. Not a table with groups of columns
 * (the scores): 16 models, the most a run has, fit on a page.
 */
export function columnBlocks(table: HTMLTableElement): HTMLTableElement[] {
  const columns = table.rows[0]?.cells.length ?? 0;
  if (columns <= COLUMNS_PER_BLOCK + 1 || table.querySelector('colgroup')) return [table];
  const parts = [table.tHead!, ...table.tBodies].map((part) => ({ part, rows: [...part.rows].map((row) => [...row.cells]) }));
  const blocks: HTMLTableElement[] = [];
  for (let from = 1; from < columns; from += COLUMNS_PER_BLOCK) {
    const block = el('table', { className: table.className });
    for (const { part, rows } of parts) {
      const copy = part.cloneNode() as HTMLElement;
      copy.append(...rows.map((cells) => el('tr', {}, cells[0]!.cloneNode(true), ...cells.slice(from, from + COLUMNS_PER_BLOCK))));
      block.append(copy);
    }
    blocks.push(block);
  }
  return blocks;
}

export type MessageKind = 'error' | 'warning' | 'info';

/** Shows a message above the page until dismissed, and returns it. Errors and warnings are announced. */
export function showMessage(kind: MessageKind, text: string | Node): HTMLElement {
  const container = $('messages');
  const close = el('button', { type: 'button', className: 'close', 'aria-label': 'Dismiss message' }, '×');
  const title = kind === 'error' ? 'Error' : kind === 'warning' ? 'Warning' : 'Note';
  const message = el('div', { className: `message ${kind}`, role: kind === 'info' ? 'status' : 'alert' }, el('strong', {}, `${title}: `), text, close);
  close.addEventListener('click', () => message.remove());
  container.append(message);
  return message;
}

export function clearMessages(): void {
  $('messages').replaceChildren();
}

/**
 * The ARIA tabs pattern: arrow keys, Home and End move between the tabs of
 * a tablist, and choosing a tab shows its panel.
 */
export function setUpTabs(tablist: HTMLElement, onChange?: (tab: HTMLElement) => void): { select(tab: HTMLElement): void } {
  const tabs = () => [...tablist.querySelectorAll<HTMLElement>('[role="tab"]')];
  const select = (tab: HTMLElement) => {
    for (const t of tabs()) {
      const selected = t === tab;
      t.setAttribute('aria-selected', String(selected));
      t.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(t.getAttribute('aria-controls')!);
      if (panel) panel.hidden = !selected;
    }
    onChange?.(tab);
  };
  tablist.addEventListener('click', (event) => {
    const tab = (event.target as HTMLElement).closest<HTMLElement>('[role="tab"]');
    if (tab && tablist.contains(tab)) select(tab);
  });
  tablist.addEventListener('keydown', (event) => {
    const all = tabs();
    const current = all.indexOf(document.activeElement as HTMLElement);
    if (current < 0) return;
    let next = -1;
    if (event.key === 'ArrowRight') next = (current + 1) % all.length;
    else if (event.key === 'ArrowLeft') next = (current - 1 + all.length) % all.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = all.length - 1;
    if (next < 0) return;
    event.preventDefault();
    all[next]!.focus();
    select(all[next]!);
  });
  return { select };
}

/** Reads a file the user chose. */
export async function readFile(file: File): Promise<ArrayBuffer> {
  return file.arrayBuffer();
}

/**
 * Opens a modal dialog and resolves with the button value it was closed with.
 * When `signal` aborts, the dialog closes without an answer ('cancel').
 */
export function openDialog(dialog: HTMLDialogElement, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve('cancel');
    dialog.returnValue = '';
    const finish = (answer: string) => {
      dialog.removeEventListener('close', onClose);
      signal?.removeEventListener('abort', onAbort);
      resolve(answer);
    };
    const onClose = () => {
      // the event comes later than the closing: it can be about an aborted question, when the next one is open
      if (!dialog.open) finish(dialog.returnValue || 'cancel');
    };
    const onAbort = () => {
      finish('cancel');
      dialog.close();
    };
    dialog.addEventListener('close', onClose);
    signal?.addEventListener('abort', onAbort);
    dialog.showModal();
  });
}
