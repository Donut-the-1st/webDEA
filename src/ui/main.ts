/**
 * The page: pyDEA's GUI (main_gui.py and gui_modules/) in a browser. The
 * Data and Solution tabs on the left, the Parameters and Weights editor tabs
 * on the right, and the Run bar below. Files are read, models run and files
 * written in a Web Worker (solver-client.ts); nothing leaves the computer.
 *
 * The parameters are the single source of truth for the options, as in
 * pyDEA: every control changes them, and the page shows them.
 */
import { blankHeadingMessage, describeBlankHeadings, describeLeftOutRows, describeTitle, findTitle, formatParameters, unsavableParameters, matchDataFile, dataFileName, readParametersFile, fileExtension, detectFileFormat, readNumber } from '../io/index.ts';
import type { CsvStyle, DataTable as FileTable, DecimalMark, OutputSheet, OutputValue, TitleGuess } from '../io/index.ts';
import { CATEGORY_AND_DATA_PARAMETERS, parameterList, pyStrip } from '../core/params.ts';
import { chosenCategories, describeRestrictionProblems, describeUnusableRestrictions, renameCategories } from '../core/restrictions.ts';
import type { RestrictionKind } from '../core/restrictions.ts';
import type { DeaData } from '../core/data.ts';
import type { ParameterName, Parameters, ReturnsToScale } from '../core/params.ts';
import { BUILD, PYDEA_COMMIT } from '../version.ts';
import { decimalExample, gridCells, pasteMark, readBlock, screenTableCells, textFromCells, valuesOf } from './clipboard.ts';
import { DataTable, describeUnusable, unusable } from './data-table.ts';
import type { Unusable } from './data-table.ts';
import { $, clearMessages, columnBlocks, download, el, MIME, openDialog, readFile, setUpTabs, showMessage } from './dom.ts';
import {
  addColumns,
  addRows,
  badChosenCells,
  categoryNames,
  chosenColumnProblem,
  claimColumn,
  claimNames,
  columnNames,
  namesBefore,
  namesTaken,
  describeRepeatedHeadings,
  dataRowIndices,
  emptyGrid,
  gridFromCells,
  gridFromDeaData,
  gridFromTable,
  gridToInput,
  gridToSave,
  headerNames,
  nameProblems,
  namesFromHeadings,
  numberText,
  pasteCells,
  removeColumns,
  removeRows,
  setCell,
  setName,
  unheadedLetters,
} from './grid.ts';
import type { Grid } from './grid.ts';
import {
  advancedOptions,
  blockedReasons,
  checkRestrictions,
  chosenNames,
  describeKept,
  followEdit,
  leaveOutRestrictions,
  renameInText,
  storeTypedLines,
  defaultParameters,
  dropUnusable,
  fitToData,
  hasFlag,
  isSbm,
  keepDataFields,
  missingFromData,
  unusedMarks,
  normalizeLoaded,
  RESTRICTION_KINDS,
  restrictionsText,
  returnsToScale,
  setFlag,
  setForm,
  setMeasure,
  setReturnsToScale,
  setRole,
  unavailable,
  withPlace,
} from './settings.ts';
import type { BlockedOption, CategoryFlag, CheckedLine, ColumnUse } from './settings.ts';
import { changeSince, dataKey, settingsKey } from './run-state.ts';
import { SolverClient, UserError } from './solver-client.ts';
import { openTable, printedSolution, renderSolution } from './solution-view.ts';

// ---------------------------------------------------------------- state

interface LoadedFile {
  name: string;
  /** The file as loaded (xlsx), so Save keeps its other sheets. */
  bytes?: Uint8Array;
  sheet: string;
}

interface Solution {
  sheets: OutputSheet[];
  params: Parameters;
  dataFile: string;
  saved: boolean;
  /** The columns the run used. */
  categories: string[];
  /** The data and settings of the run, to compare with those of now (run-state.ts). */
  key: { data: string; settings: string };
}

/** The key of the choices of columns and the weight restrictions, without the options. */
function choicesKey(params: Parameters): string {
  return settingsKey(keepDataFields(defaultParameters(), params));
}

/** The key of the options, without the choices of columns and the weight restrictions. */
function optionsKey(params: Parameters): string {
  return settingsKey(keepDataFields(params, defaultParameters()));
}

const state = {
  grid: emptyGrid(20, 5),
  /** The Use as choice of each column (pyDEA's In/Out boxes and categorical choice). Only the user unticks it, also while the column can't be used. */
  roles: [] as (ColumnUse | null)[],
  dataFile: null as LoadedFile | null,
  dataModified: false,
  /** Counts the edits, so that a save that waited for a run knows whether the table changed since. */
  dataRevision: 0,
  params: defaultParameters(),
  paramsFile: null as string | null,
  weightTexts: { ABS_WEIGHT_RESTRICTIONS: '', VIRTUAL_WEIGHT_RESTRICTIONS: '', PRICE_RATIO_RESTRICTIONS: '' } as Record<RestrictionKind, string>,
  /** The texts when they were last the same as the parameters (pyDEA's written_text): only a text that the user changed since is stored. */
  storedTexts: { ABS_WEIGHT_RESTRICTIONS: '', VIRTUAL_WEIGHT_RESTRICTIONS: '', PRICE_RATIO_RESTRICTIONS: '' } as Record<RestrictionKind, string>,
  weightLines: null as Record<RestrictionKind, CheckedLine[]> | null,
  solution: null as Solution | null,
  running: false,
  /**
   * The keys of the options, and of the choices of columns with the
   * restrictions, that the user has nothing to lose of: as at the start, or
   * last saved or loaded. Two, because a load can replace only one of them.
   */
  savedOptions: optionsKey(defaultParameters()),
  savedChoices: choicesKey(defaultParameters()),
};

const client = new SolverClient();

// ---------------------------------------------------------------- elements

const runButton = $<HTMLButtonElement>('run');
const cancelButton = $<HTMLButtonElement>('cancel');
const progress = $<HTMLProgressElement>('progress');
const status = $<HTMLSpanElement>('status');

const mainTabs = setUpTabs($('tab-data').parentElement!);
setUpTabs($('tab-params').parentElement!);

$('webdea-version').textContent = `${BUILD.date} (${BUILD.commit})`;
const pydeaLink = $<HTMLAnchorElement>('pydea-commit');
pydeaLink.textContent = PYDEA_COMMIT.slice(0, 7);
pydeaLink.href = `https://github.com/Donut-the-1st/pyDEA/commit/${PYDEA_COMMIT}`;

client.onVersion = (version) => void ($('highs-version').textContent = `HiGHS ${version}`);
const loadingStatus = status.textContent;
/** Files can be read and saved before HiGHS has loaded: what was said about them since stays. */
const sayLoaded = (text: string): void => {
  if (status.textContent === loadingStatus) status.textContent = text;
};
client.ready.then(
  () => sayLoaded('Ready.'),
  (error: Error) => {
    sayLoaded(`Error: ${error.message}`);
    // a run that waits for the solver reports the failure itself
    if (!state.running) showMessage('error', `The solver could not be loaded: ${error.message}`);
  },
);

// ---------------------------------------------------------------- errors

function errorText(error: unknown, what: string): string {
  if (error instanceof UserError) return error.message;
  return `${what}: ${error instanceof Error ? error.message : String(error)}`;
}

function reportError(error: unknown, what: string): void {
  // cancelling a run stops the worker, and with it the files that waited for the run
  if (error instanceof DOMException && error.name === 'AbortError') return void showMessage('warning', `${what}, because the run was cancelled. Try again.`);
  showMessage('error', errorText(error, what));
}

/** Shows why a run stopped beside the Run button, where it is in view; '' takes it away. */
function showRunError(text: string): void {
  const box = $('run-error');
  box.replaceChildren();
  if (!text) return;
  // its × is drawn by the style sheet, so that the box's text is the message
  const close = el('button', { type: 'button', className: 'close', 'aria-label': 'Dismiss error' });
  close.addEventListener('click', () => {
    showRunError('');
    $('run').focus();
  });
  // a long message scrolls, also with the keyboard; the style sheet keeps its line breaks
  box.append(el('div', { className: 'run-error-text', tabindex: '0' }, `Error: ${text}`), close);
}

// the page leaves room below it for the run bar, which an error makes taller
new ResizeObserver(([bar]) => {
  const height = bar!.borderBoxSize[0]!.blockSize;
  // not while it is hidden for printing: a page that is shorter loses its scrolling
  if (height) document.documentElement.style.setProperty('--run-bar-height', `${height}px`);
}).observe(document.querySelector('.run-bar')!);

// ---------------------------------------------------------------- data table

const table = new DataTable($('data-table-wrap'), $('data-pager'), {
  cell(row, column, text) {
    const before = unusableColumns();
    const edit = setCell(state.grid, row, column, text);
    markDataModified();
    if (edit.namedRow !== undefined || edit.namedColumn !== undefined) {
      // pyDEA names the row and the column; show the names
      const focused = document.activeElement as HTMLInputElement | null;
      const selection = focused?.selectionStart ?? null;
      renderTable();
      const again = document.querySelector<HTMLInputElement>(`input[data-kind="cell"][data-row="${row}"][data-column="${column}"]`);
      again?.focus();
      if (again && selection !== null) again.setSelectionRange(selection, selection);
    }
    // a column named by this edit has a new heading
    columnsChanged(edit.namedColumn === undefined ? [column] : undefined);
    announceColumns(before, [column]);
  },
  name(row, text) {
    setName(state.grid, row, text);
    markDataModified();
    columnsChanged([]);
  },
  header(column, text) {
    const before = unusableColumns();
    state.grid.categories[column] = text;
    markDataModified();
    columnsChanged();
    announceColumns(before, [column]);
  },
  dmuHeader(text) {
    state.grid.dmuHeader = text;
    markDataModified();
  },
  role(column, role) {
    // there is one categorical variable: choosing it for a column takes it from any other
    if (role === 'categorical') state.roles = state.roles.map((r) => (r === 'categorical' ? null : r));
    state.roles[column] = role;
    // a column being chosen takes its name, if a change of cells left it without
    // one; a column being unticked still has its name here
    const renamed = role !== null && !state.grid.names![column]?.held && takeNames(undefined, column);
    // the list can be used only for a column that can then have a name
    const { name } = state.grid.names![column]!;
    state.params = setRole(state.params, name, role === 'categorical' ? null : role);
    if (role === 'categorical') state.params = { ...state.params, CATEGORICAL_CATEGORY: name };
    else if (state.params.CATEGORICAL_CATEGORY === name) state.params = { ...state.params, CATEGORICAL_CATEGORY: '' };
    columnsChanged(undefined, renamed);
  },
  addRow() {
    addRows(state.grid, 1);
    dropUndo();
    renderTable();
  },
  paste(row, column, cells) {
    void paste(row, column, cells);
  },
});

// the boxes that select rows and columns for removal show only while the panel with the Remove buttons is open
const modifyTable = $('modify-table') as HTMLDetailsElement;
modifyTable.addEventListener('toggle', () => {
  $('data-table-wrap').classList.toggle('selecting', modifyTable.open);
  // hidden boxes must not stay ticked: a later Remove would delete rows the user can't see
  if (!modifyTable.open && (table.selectedRows.size || table.selectedColumns.size)) {
    table.selectedRows.clear();
    table.selectedColumns.clear();
    renderTable();
  }
});

/**
 * Renames categories, all at once, in the parameters and the weights editor.
 * Restrictions that a column would get only by its new name are left out, and
 * the user is told. Everything else in the editor stays as it was typed.
 * `ticked` is a column being chosen (namesTaken).
 */
function renameEverywhere(renames: readonly [string, string][], ticked?: number): void {
  if (!renames.length) return;
  storeWeights();
  const names = namesBefore(state.grid, renames);
  const taken = namesTaken(state.grid, state.roles, renames, ticked);
  const left = leaveOutRestrictions({ params: state.params, texts: state.weightTexts, lines: state.weightLines }, taken, state.grid, names);
  state.params = left.params;
  state.weightTexts = left.texts;
  state.weightLines = left.lines;
  if (left.messages.length) showMessage('warning', el('div', {}, ...left.messages.map((line) => el('div', {}, line))));
  state.params = renameCategories(state.params, renames, names);
  for (const { name: kind } of RESTRICTION_KINDS) state.weightTexts[kind] = renameInText(state.weightTexts[kind], kind, renames, names);
  state.storedTexts = { ...state.weightTexts };
}

/**
 * Columns take and give up names (claimNames), and the parameters and
 * restrictions follow. Returns whether a column that could use its name has
 * another one, chosen or not: the lines must then be checked again.
 */
function takeNames(edited?: readonly number[], ticked?: number): boolean {
  const before = state.grid.names?.map((own) => (own?.held ? own.name : undefined));
  renameEverywhere(claimNames(state.grid, state.roles, edited, ticked), ticked);
  return state.grid.names!.some((own, c) => before?.[c] !== undefined && own !== undefined && own.name !== before[c]);
}

/**
 * After the table or a choice changed: columns take and give up names, and the
 * parameters and restrictions follow. `edited` is given when only cells
 * changed (claimNames). `renamed` says that columns were renamed just before.
 * Without a new name only the marked lines are checked again, as another can be
 * half typed.
 */
function columnsChanged(edited?: readonly number[], renamed = false): void {
  renamed = takeNames(edited) || renamed;
  state.params = dropUnusable(state.params, categoryNames(state.grid));
  if (renamed || hasMarks()) checkWeights(!renamed);
  table.refreshColumns(state.roles);
  renderAfterCategories();
}

/** What is wrong with each column, by its place. */
const unusableColumns = (): (Unusable | null)[] => state.grid.categories.map((_, c) => unusable(state.grid, c, state.roles[c] ?? null));

const sameProblem = (a: Unusable | null | undefined, b: Unusable | null | undefined): boolean => a?.stops === b?.stops && a?.reason === b?.reason;

/** The columns that the status (#column-status) says became unusable, and why. */
let announced = new Map<number, Unusable>();

/**
 * After an edit or a paste: tells a screen reader which columns became
 * unusable, or for another reason than `before`; only those in `edited`, if
 * it is given. Not in the run bar: on a small screen the text takes two lines
 * there, and would move the Run button.
 */
function announceColumns(before: readonly (Unusable | null)[], edited?: readonly number[]): void {
  // only a change, so that a screen reader isn't given the same sentence for every key
  const changed = unusableColumns().flatMap((now, c) => (now && !sameProblem(now, before[c]) && (!edited || edited.includes(c)) ? [[c, now] as const] : []));
  if (!changed.length) return;
  announced = new Map(changed);
  $('column-status').textContent = describeUnusable(changed.map(([, now]) => now));
}

/** Takes what the status says of columns away once it is no longer so, or is about columns that were replaced or removed. */
function updateColumnStatus(replaced = false): void {
  if (!announced.size) return;
  const now = unusableColumns();
  if (!replaced && [...announced].every(([c, problem]) => sameProblem(now[c], problem))) return;
  $('column-status').textContent = '';
  announced.clear();
}

function renderTable(): void {
  while (state.roles.length < state.grid.categories.length) state.roles.push(null);
  table.render(state.grid, state.roles);
}

function markDataModified(): void {
  dropUndo();
  state.dataModified = true;
  state.dataRevision++;
  renderFileName();
  updateHeadingWarning();
}

/** The one warning that names the columns loaded without a heading, a line each (pyDEA's dialog). */
let headingWarning: HTMLElement | null = null;

function showHeadingWarning(lines: string[]): void {
  if (lines.length) headingWarning = showMessage('warning', el('div', { className: 'heading-warning' }, ...lines.map((line) => el('div', {}, line))));
}

/** Takes out the lines of columns that have since got a heading, or been removed or emptied. */
function updateHeadingWarning(): void {
  if (!headingWarning) return;
  const still = new Set(unheadedLetters(state.grid).map(blankHeadingMessage));
  const gone = [...headingWarning.querySelectorAll('.heading-warning > div')].filter((line) => !still.has(line.textContent!));
  if (!gone.length) return;
  // it was announced when it appeared: a screen reader must not read it out again as lines go
  headingWarning.setAttribute('aria-live', 'off');
  for (const line of gone) line.remove();
  if (!headingWarning.querySelector('.heading-warning > div')) headingWarning.remove();
}

function renderFileName(): void {
  const name = state.dataFile?.name;
  const none = state.dataModified ? 'none (not saved)' : 'none (type data into the table, or load a file)';
  $('data-file-name').textContent = `File: ${name ? `${name}${state.dataModified ? '*' : ''}` : none}`;
}

/** The warning about restrictions that the last saved parameters file has and a run can't use: the next save replaces it. */
let savedWarning: HTMLElement | null = null;

/** The message about the choices kept for the data on the page. */
let keptMessage: HTMLElement | null = null;

/**
 * Replaces the data. With `keep`, the columns that are chosen keep their use,
 * marks and weight restrictions if the new data has their headings. Without
 * it, or if the data has none of them, these start empty (pyDEA's clear_all,
 * then show_data). The options always stay. `source` is what the message
 * about the kept choices calls the new data.
 */
function useGrid(grid: Grid, file: LoadedFile | null, keep: boolean, source?: string): void {
  const before = { params: currentParams(), texts: { ...state.weightTexts }, unsaved: choicesUnsaved() };
  // it is about cells for the data being replaced
  pasteQuestion?.abort();
  // they are about the columns of the data being replaced
  keptMessage?.remove();
  keptMessage = null;
  headingWarning?.remove();
  headingWarning = null;
  savedWarning?.remove();
  savedWarning = null;
  showRunError('');
  updateColumnStatus(true);
  state.grid = grid;
  state.roles = grid.categories.map(() => null);
  claimNames(grid, state.roles);
  state.dataFile = file;
  state.dataModified = false;
  const cleared = { ...state.params };
  for (const name of CATEGORY_AND_DATA_PARAMETERS) cleared[name] = '';
  cleared.DATA_FILE = file?.name ?? '';
  state.params = cleared;
  // the restrictions belong to the old data (pyDEA's remove_all_weights)
  for (const { name } of RESTRICTION_KINDS) state.weightTexts[name] = '';
  state.storedTexts = { ...state.weightTexts };
  state.weightLines = null;
  table.page = 1;
  table.selectedRows.clear();
  table.selectedColumns.clear();
  progress.value = 0;
  renderFileName();
  const names = keep ? chosenNames(before.params) : [];
  const params = fitToHeadings(before.params, names);
  const found = categoryNames(grid);
  const kept = names.filter((name) => found.includes(name));
  if (kept.length) {
    const missing = names.filter((name) => !found.includes(name));
    state.params = { ...params, DATA_FILE: cleared.DATA_FILE };
    // as they were typed, also lines that are not validated yet
    state.weightTexts = before.texts;
    state.storedTexts = { ...before.texts };
    showChoices();
    checkWeights();
    const lines = [describeKept(kept, missing, source), ...describeNamedColumns(names)];
    keptMessage = showMessage(missing.length || lines.length > 1 ? 'warning' : 'info', el('div', {}, ...lines.map((line) => el('div', {}, line))));
  } else {
    renderTable();
    renderAfterCategories();
    renderWeights();
  }
  // choices that are kept and were not saved can still be lost
  if (!before.unsaved || !kept.length) markChoicesSaved();
}

/**
 * Finds the columns of the data on the page that `names` means, by their
 * headings (claimColumn), and returns `wanted` without the inputs and outputs
 * that the data does not have. The columns get these names, also ones with
 * values that can't be used.
 */
function fitToHeadings(wanted: Parameters, names: readonly string[]): Parameters {
  namesFromHeadings(state.grid);
  for (const name of names) claimColumn(state.grid, name);
  return fitToData(wanted, categoryNames(state.grid));
}

/** What to say about the columns that were found by `names`: which of several with one heading is used, and the values that can't be used. */
function describeNamedColumns(names: readonly string[]): string[] {
  const bad = badChosenCells(state.grid, state.roles);
  return [...describeRepeatedHeadings(state.grid, names), ...(bad ? [bad] : [])];
}

/** Shows the columns that the parameters choose. */
function showChoices(): void {
  rolesFromParams();
  renderTable();
  columnsChanged();
}

/** Sets the columns' Use as lists to match the parameters (pyDEA's on_load_categories), also of columns that can't be used. */
function rolesFromParams(): void {
  state.roles = state.grid.categories.map(() => null);
  const choose = (name: string, use: ColumnUse) => {
    const column = claimColumn(state.grid, name);
    if (column !== null) state.roles[column] ??= use;
  };
  for (const name of parameterList(state.params.INPUT_CATEGORIES)) choose(name, 'input');
  for (const name of parameterList(state.params.OUTPUT_CATEGORIES)) choose(name, 'output');
  if (state.params.CATEGORICAL_CATEGORY) choose(state.params.CATEGORICAL_CATEGORY, 'categorical');
}

/**
 * One choice of data to load: a data file, an example, or a parameters file
 * with its data. Loading waits for files, for a run and for the user's
 * answers, and another choice can be made meanwhile: only the last one counts.
 */
interface Load {
  /** Loads are numbered as the user chooses them. */
  order: number;
  /** Aborted when a later load starts, to close a question that is open. */
  stop: AbortController;
  /** To call when the load is over: it was used, failed, or was cancelled or replaced. */
  finish: () => void;
  /** Resolves when all loads chosen before this one are over. */
  earlierFinished: Promise<unknown>;
}

let loadsChosen = 0;
let allFinished: Promise<unknown> = Promise.resolve();
function newLoad(): Load {
  let finish = () => {};
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const earlierFinished = allFinished;
  allFinished = Promise.all([earlierFinished, finished]);
  return { order: ++loadsChosen, stop: new AbortController(), finish, earlierFinished };
}
/** The last load of data that started. */
let lastLoad = newLoad();
lastLoad.finish();
/** The order of the last parameters file that could be read, and whose data, if it has any, started to load. */
let lastParameters = 0;

/** Whether a later load of data has started, so that this one must stop. */
function isReplaced(load: Load): boolean {
  return load.order < lastLoad.order;
}

/** Starts a load, once the user agreed to discard the data: earlier ones stop. */
function startLoad(load: Load): void {
  lastLoad.stop.abort();
  lastLoad.finish();
  lastLoad = load;
}

/**
 * Reads a data file, asking what it has to: the sheet, whether to leave out a
 * title, and the decimal mark. Null if the user cancels, there is nothing to
 * load, or a later load has started. `leftOut` is the title that was left out.
 */
async function readDataFile(file: File, load: Load): Promise<{ table: FileTable; bytes: Uint8Array; leftOut?: TitleGuess } | null> {
  const { signal } = load.stop;
  // it can be chosen, so that the page can say what to do with it
  if (fileExtension(file.name).toLowerCase() === '.xls') throw new UserError("webDEA can't read .xls files. Open it in Excel, save it as .xlsx, then load that file.");
  const buffer = await readFile(file);
  if (signal.aborted) return null;
  const bytes = new Uint8Array(buffer);
  let sheet = '';
  if (detectFileFormat(file.name, bytes) === 'xlsx') {
    const names = await client.request('sheetNames', { bytes: buffer.slice(0) });
    if (signal.aborted) return null;
    if (names.length === 0) {
      showMessage('error', 'The workbook has no sheets');
      return null;
    }
    if (names.length > 1) {
      const chosen = await chooseSheet(names, signal);
      if (!chosen) return null;
      sheet = chosen;
    } else sheet = names[0]!;
  }
  let headingRow: number | undefined;
  const read = (decimalMark?: DecimalMark) => client.request('readData', { fileName: file.name, bytes: buffer.slice(0), sheet, decimalMark, headingRow });
  let table = await read();
  if (signal.aborted) return null;
  // the title first: without it, the headings are not taken for values when the decimal mark is worked out
  let leftOut: TitleGuess | undefined;
  if (table.titleGuess) {
    const answer = await askAboutTitle(table.titleGuess, signal);
    if (answer === 'cancel') return null;
    if (answer === 'yes') {
      leftOut = table.titleGuess;
      headingRow = leftOut.headingRow;
      table = await read();
      if (signal.aborted) return null;
    }
  }
  if (table.decimalQuestion !== undefined) {
    // the same dialog can be open for pasted cells
    pasteQuestion?.abort();
    const mark = await chooseDecimalMark(table.decimalQuestion, signal);
    if (!mark) return null;
    table = await read(mark);
    if (signal.aborted) return null;
  }
  return { table, bytes, leftOut };
}

/** Asks whether the headings below a title should be used (pyDEA's ask_about_title). */
async function askAboutTitle(guess: TitleGuess, signal: AbortSignal, source?: 'paste'): Promise<'yes' | 'no' | 'cancel'> {
  $('title-question').textContent = describeTitle(guess, source);
  return (await openDialog($<HTMLDialogElement>('title-dialog'), signal)) as 'yes' | 'no' | 'cancel';
}

async function chooseSheet(names: string[], signal: AbortSignal): Promise<string | null> {
  const dialog = $<HTMLDialogElement>('sheet-dialog');
  const select = $<HTMLSelectElement>('sheet-select');
  select.replaceChildren(...names.map((name) => el('option', { value: name }, name)));
  return (await openDialog(dialog, signal)) === 'ok' ? select.value : null;
}

/** What the question about the decimal mark says of where the numbers are. */
const NUMBERS_IN = {
  file: { where: 'In this file', twoWays: 'This file writes numbers in two ways. Which is its decimal mark?' },
  paste: { where: 'In the pasted cells', twoWays: 'The pasted cells write numbers in two ways. Which is their decimal mark?' },
};

/** Asks what the decimal mark of a semicolon file or of pasted cells is, showing how each answer reads `value`. */
async function chooseDecimalMark(value: string, signal: AbortSignal, source: keyof typeof NUMBERS_IN = 'file'): Promise<DecimalMark | null> {
  const { where, twoWays } = NUMBERS_IN[source];
  const readings = ([',', '.'] as const).map((mark) => {
    const number = readNumber(value, mark);
    return { mark, number: typeof number === 'number' ? numberText(number) : null };
  });
  let question = twoWays;
  if (value === '1.234' || value === '1,234') {
    question = `${where}, is ${value} one thousand two hundred and thirty-four, or a little more than one?`;
  } else if (readings.every((r) => r.number !== null)) {
    // the reading with thousands marks (the larger one) first
    const [large, small] = readings.map((r) => r.number!).sort((a, b) => Math.abs(Number(b)) - Math.abs(Number(a)));
    question = `${where}, is ${value} the number ${large} or the number ${small}?`;
  }
  $('decimal-question').textContent = question;
  for (const { mark, number } of readings) {
    const name = mark === ',' ? 'Comma' : 'Point';
    $(mark === ',' ? 'decimal-comma' : 'decimal-point').textContent =
      `${name} is the decimal mark: ${value} ${number === null ? 'is not a number' : `is read as ${number}`}`;
  }
  const answer = await openDialog($<HTMLDialogElement>('decimal-dialog'), signal);
  return answer === ',' || answer === '.' ? answer : null;
}

/** Loads a data file, with `keep` as useGrid takes it; false if it was not loaded, or a later load has started. */
async function loadData(file: File, load: Load, keep: boolean): Promise<boolean> {
  if (isReplaced(load) || !confirmDiscardData()) return false;
  startLoad(load);
  const revision = state.dataRevision;
  const reading = `Reading ${file.name}…`;
  status.textContent = reading;
  try {
    const read = await readDataFile(file, load);
    if (isReplaced(load)) return false;
    if (!read) {
      status.textContent = 'Ready.';
      return false;
    }
    if (!confirmDiscardEdits(revision)) {
      if (status.textContent === reading) status.textContent = 'Ready.';
      return false;
    }
    useGrid(gridFromTable(read.table), { name: file.name, bytes: read.bytes, sheet: read.table.sheet }, keep);
    status.textContent = `Loaded ${file.name}${read.table.sheet ? `, sheet ${read.table.sheet}` : ''}: ${dataRowIndices(state.grid).length} DMUs.`;
    if (read.leftOut) {
      const { titleRow, headingRow } = read.leftOut;
      // several rows: the warning says which, so the status does not say it too
      if (headingRow - 1 === titleRow) status.textContent += ` The title in row ${titleRow} was left out.`;
      showMessage('warning', describeLeftOutRows(read.leftOut));
    }
    showHeadingWarning(describeBlankHeadings(read.table));
    return true;
  } catch (error) {
    if (isReplaced(load)) return false;
    status.textContent = 'Ready.';
    reportError(error, `Could not read ${file.name}`);
    return false;
  }
}

function confirmDiscardData(): boolean {
  return !state.dataModified || window.confirm('The data has changes that are not saved. Discard them?');
}

/**
 * Asks again if the data was edited since `revision` (state.dataRevision when
 * the user answered): reading a file waits for a run in progress, and the
 * table can change meanwhile.
 */
function confirmDiscardEdits(revision: number): boolean {
  return state.dataRevision === revision || confirmDiscardData();
}

$<HTMLInputElement>('data-file').addEventListener('change', async (event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  // WebKit takes the focus away at a click: a run that ends, and a question about the file, must know that the user is here
  if (document.activeElement === document.body) input.focus({ preventScroll: true });
  const load = newLoad();
  try {
    await loadData(file, load, true);
  } finally {
    load.finish();
  }
});

// pasting cells copied from a spreadsheet

/** The question about the decimal mark of pasted cells, while it is open. */
let pasteQuestion: AbortController | null = null;

/** All that a paste can change, as it was before, for Undo. */
interface BeforePaste {
  /** The grid itself, and a copy of what was in it: a paste can change it or replace it. */
  grid: Grid;
  content: Grid;
  state: Pick<typeof state, 'roles' | 'params' | 'weightTexts' | 'storedTexts' | 'weightLines' | 'dataFile' | 'dataModified' | 'savedOptions' | 'savedChoices'>;
  /** The lines of the warning about columns without a heading. */
  headingLines: string[];
  /** The warning about the last saved parameters file, if the paste took it away. */
  savedWarning: HTMLElement | null;
  /** The first row of the page that was shown. */
  firstRow: number;
  /** Where the cells were pasted. */
  row: number;
  column: number;
}

/** What Undo brings back; null if there is no paste, or something changed after it. */
let beforePaste: BeforePaste | null = null;
/** The messages that the paste gave. */
let pasteMessages: Element[] = [];

const headingLines = (): string[] =>
  headingWarning?.isConnected ? [...headingWarning.querySelectorAll('.heading-warning > div')].map((line) => line.textContent!) : [];

function stateBeforePaste(row: number, column: number): BeforePaste {
  const { roles, params, weightTexts, storedTexts, weightLines, dataFile, dataModified, savedOptions, savedChoices } = state;
  return {
    grid: state.grid,
    content: structuredClone(state.grid),
    // not the file, which can be large and is never changed
    state: { ...structuredClone({ roles, params, weightTexts, storedTexts, weightLines }), dataFile, dataModified, savedOptions, savedChoices },
    headingLines: headingLines(),
    savedWarning: null,
    firstRow: (table.page - 1) * table.pageSize,
    row,
    column,
  };
}

/** After a change of the data, the choices, the settings or the saved state: a paste before it can't be undone. */
function dropUndo(): void {
  if (!beforePaste) return;
  beforePaste = null;
  pasteMessages = [];
  $('paste-message').replaceChildren();
}

function undoPaste(): void {
  const before = beforePaste;
  if (!before) return;
  for (const message of pasteMessages) message.remove();
  dropUndo();
  // the same object as before, as a save that waits for a run knows its data by it
  state.grid = before.grid;
  for (const key of Object.keys(state.grid) as (keyof Grid)[]) delete state.grid[key];
  Object.assign(state.grid, before.content);
  Object.assign(state, before.state);
  // a new number: a save or a load that waits must see that the table changed
  state.dataRevision++;
  if (headingLines().length !== before.headingLines.length) {
    headingWarning?.remove();
    showHeadingWarning(before.headingLines);
  }
  if (before.savedWarning) {
    savedWarning = before.savedWarning;
    $('messages').append(savedWarning);
  }
  showRunError('');
  table.page = Math.floor(before.firstRow / table.pageSize) + 1;
  table.selectedRows.clear();
  table.selectedColumns.clear();
  renderTable();
  renderFileName();
  renderWeights();
  renderAfterCategories();
  table.focusCell(before.row, before.column);
  status.textContent = 'The paste was undone.';
}

const counted = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/**
 * Pastes cells from this row and column on (pasteCells). A table pasted at the
 * heading of the DMU names replaces the data, as loading a file does, so that
 * the choices follow the headings. Headings alone, also below blank rows or a
 * title that are left out, don't.
 */
async function paste(row: number, column: number, cells: string[][]): Promise<void> {
  const widthOf = (lines: string[][]) => lines.reduce((widest, line) => Math.max(widest, line.length), 0);
  const isTable = (lines: string[][]) => lines.length > 1 && widthOf(lines) > 1;
  const atCorner = row < 0 && column < 0 && isTable(cells);
  /** As in a file, the first row that isn't blank has the headings. */
  const fromHeadings = (lines: string[][]) => lines.slice(Math.max(0, lines.findIndex((line) => line.some((text) => pyStrip(text) !== ''))));
  const load = atCorner && isTable(fromHeadings(cells)) ? newLoad() : null;
  /** Takes away the status that the load of a file can have left, if this paste stopped it. During a run the status is the progress. */
  const clearStatus = () => {
    if (load && !isReplaced(load) && !state.running) status.textContent = 'Ready.';
  };
  let leftOut: TitleGuess | undefined;
  try {
    if (load) {
      const guess = findTitle(cells);
      const below = guess && cells.slice(guess.headingRow - 1);
      // only No then replaces the data
      const discardsLater = below !== undefined && !isTable(below);
      if (!discardsLater && !confirmDiscardData()) return;
      startLoad(load);
      const answer = guess && (await askAboutTitle(guess, load.stop.signal, 'paste'));
      if (answer === 'cancel') return clearStatus();
      if (answer === 'yes') {
        leftOut = guess!;
        cells = below!;
      } else if (discardsLater && !confirmDiscardData()) return clearStatus();
    }
    // after the question, which gives the rows their numbers among all pasted
    if (atCorner) cells = fromHeadings(cells);
    const values = valuesOf(cells, row, column);
    let mark = pasteMark(values);
    if (mark === 'ask') {
      pasteQuestion = load?.stop ?? new AbortController();
      mark = await chooseDecimalMark(decimalExample(values), pasteQuestion.signal, 'paste');
      pasteQuestion = null;
      if (!mark) return clearStatus();
    }
    const block = readBlock(cells, row, column, mark);
    const width = widthOf(cells);
    const before = stateBeforePaste(row, column);
    const earlier = new Set($('messages').children);
    if (load && isTable(cells)) {
      if (savedWarning?.isConnected) before.savedWarning = savedWarning;
      useGrid(gridFromCells(block), null, true, 'the pasted table');
      markDataModified();
      if (leftOut) showMessage('warning', describeLeftOutRows(leftOut, 'paste'));
      showHeadingWarning(unheadedLetters(state.grid).map(blankHeadingMessage));
      status.textContent = `Pasted a table: ${dataRowIndices(state.grid).length} DMUs.`;
    } else {
      pasteBlock(row, column, block, width);
      if (leftOut) {
        showMessage('warning', describeLeftOutRows(leftOut, 'paste'));
        clearStatus();
      }
    }
    table.focusCell(row, column);
    const undo = el('button', { type: 'button' }, 'Undo');
    undo.addEventListener('click', undoPaste);
    beforePaste = before;
    pasteMessages = [...$('messages').children].filter((message) => !earlier.has(message));
    $('paste-message').replaceChildren(el('span', {}, `Pasted ${counted(cells.length, 'row')} and ${counted(width, 'column')}.`), undo);
  } finally {
    load?.finish();
  }
}

/** Pastes a block into the table. The columns are checked and the page is drawn once, not for each cell. */
function pasteBlock(row: number, column: number, block: string[][], width: number): void {
  const headings = [...state.grid.categories];
  const before = unusableColumns();
  pasteCells(state.grid, row, column, block);
  // pasted, or given to a column without one (setCell)
  const newHeadings = (row < 0 && column + block[0]!.length > 0) || state.grid.categories.some((name, c) => name !== headings[c]);
  markDataModified();
  if (row < 0 && block.length > 1) {
    // the values are in the first rows, and the headings can be used from any page
    table.page = 1;
    // rows are selected on one page at a time (DataTable.goTo)
    table.selectedRows.clear();
  }
  renderTable();
  columnsChanged(newHeadings ? undefined : Array.from({ length: width }, (_, j) => column + j).filter((c) => c >= 0));
  announceColumns(before);
}

interface Sample {
  title: string;
  inputs: string[];
  outputs: string[];
  data: DeaData;
}

// a button, because the arrow keys choose in the list on their way to an example
$('load-sample').addEventListener('click', async () => {
  const key = $<HTMLSelectElement>('sample').value;
  if (!confirmDiscardData()) return;
  const load = newLoad();
  startLoad(load);
  const revision = state.dataRevision;
  // instead of the status of an earlier load
  const reading = 'Reading the example…';
  status.textContent = reading;
  const notLoaded = () => {
    if (status.textContent === reading) status.textContent = 'Ready.';
  };
  try {
    // BASE_URL is the GitHub Pages base path in production builds
    const response = await fetch(`${import.meta.env.BASE_URL}samples/${key}.json`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const sample = (await response.json()) as Sample;
    if (isReplaced(load)) return;
    if (!confirmDiscardEdits(revision)) return notLoaded();
    useGrid(gridFromDeaData(sample.data), { name: `${key}.csv`, sheet: '' }, false);
    for (const c of sample.inputs) state.params = setRole(state.params, c, 'input');
    for (const c of sample.outputs) state.params = setRole(state.params, c, 'output');
    rolesFromParams();
    renderTable();
    renderAfterCategories();
    markChoicesSaved();
    status.textContent = `Loaded the example ${sample.title}.`;
  } catch (error) {
    if (isReplaced(load)) return;
    notLoaded();
    reportError(error, 'Could not load the example');
  } finally {
    load.finish();
  }
});

// add and remove rows and columns, clear all (pyDEA's TableModifierFrame)

function countFrom(id: string): number {
  const n = Math.trunc(Number($<HTMLInputElement>(id).value));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 100) : 1;
}

$('add-rows').addEventListener('click', () => {
  addRows(state.grid, countFrom('row-count'));
  dropUndo();
  renderTable();
  table.goTo(Number.MAX_SAFE_INTEGER);
});
$('add-columns').addEventListener('click', () => {
  const n = countFrom('column-count');
  addColumns(state.grid, n);
  dropUndo();
  renderTable();
});
$('remove-rows').addEventListener('click', () => {
  if (!table.selectedRows.size) return showMessage('info', 'Tick the Select box at the start of each row to remove, then press Remove selected rows.');
  removeRows(state.grid, table.selectedRows);
  table.selectedRows.clear();
  markDataModified();
  renderTable();
  columnsChanged([...state.grid.categories.keys()]);
});
$('remove-columns').addEventListener('click', () => {
  if (!table.selectedColumns.size) return showMessage('info', 'Tick the Select box above each column to remove, then press Remove selected columns.');
  const removed = table.selectedColumns;
  for (const c of removed) {
    const own = state.grid.names?.[c];
    if (!own?.held) continue;
    state.params = setRole(state.params, own.name, null);
    // before another column can take the name
    if (state.params.CATEGORICAL_CATEGORY === own.name) state.params = { ...state.params, CATEGORICAL_CATEGORY: '' };
  }
  updateColumnStatus(true);
  removeColumns(state.grid, removed);
  state.roles = state.roles.filter((_, c) => !removed.has(c));
  table.selectedColumns.clear();
  markDataModified();
  renderTable();
  columnsChanged();
});
$('clear-all').addEventListener('click', () => {
  if (window.confirm('Are you sure you want to delete all input data?')) useGrid(emptyGrid(20, 5), null, false);
});

// saving the data (pyDEA's Save and Save as...)

async function saveData(fileName: string, sheet: string, existing?: Uint8Array): Promise<void> {
  // the save waits for a run in progress, and the table can change meanwhile
  const grid = state.grid;
  const revision = state.dataRevision;
  try {
    const bytes = await client.request('dataFile', { fileName, table: gridToSave(grid), sheet, existing });
    // a name with no extension keeps the format of the file it replaces, else xlsx (dataFileBytes)
    const isXlsx = detectFileFormat(fileName, fileExtension(fileName) ? undefined : existing, 'xlsx') === 'xlsx';
    download(fileName, bytes, isXlsx ? MIME.xlsx : MIME.csv);
    if (state.grid !== grid) {
      // other data was loaded: the file is not its file
      status.textContent = `Saved the earlier data as ${fileName}.`;
      return;
    }
    // the saved bytes stay with the file: an xlsx keeps its other sheets, and a
    // name with no extension keeps its format at the next save
    dropUndo();
    state.dataFile = { name: fileName, bytes, sheet: isXlsx ? sheet : '' };
    state.params = { ...state.params, DATA_FILE: fileName };
    const changed = state.dataRevision !== revision;
    // also true after Undo of a paste: the file has the pasted cells, and the table hasn't
    state.dataModified = changed;
    renderFileName();
    status.textContent = `Saved the data as ${fileName}.`;
    if (changed) showMessage('warning', `${fileName} does not have the changes made after you pressed Save. Save again to include them.`);
  } catch (error) {
    reportError(error, 'Could not save the data');
  }
}

$('data-save').addEventListener('click', () => {
  const file = state.dataFile;
  if (!file) return void saveDataAs();
  void saveData(file.name, file.sheet || 'Data', file.bytes);
});

async function saveDataAs(): Promise<void> {
  const dialog = $<HTMLDialogElement>('save-dialog');
  const nameInput = $<HTMLInputElement>('save-name');
  const current = state.dataFile?.name ?? 'data.xlsx';
  const extension = fileExtension(current);
  nameInput.value = extension ? current.slice(0, -extension.length) : current;
  const format = extension.toLowerCase() === '.csv' ? '.csv' : '.xlsx';
  dialog.querySelector<HTMLInputElement>(`input[name="save-format"][value="${format}"]`)!.checked = true;
  if ((await openDialog(dialog)) !== 'ok') return;
  const chosen = dialog.querySelector<HTMLInputElement>('input[name="save-format"]:checked')!.value;
  let name = pyStrip(nameInput.value) || 'data';
  if (fileExtension(name).toLowerCase() !== chosen) name += chosen;
  await saveData(name, 'Data');
}
$('data-save-as').addEventListener('click', () => void saveDataAs());

// copying a table for a spreadsheet

/** What the last copy said, in the run bar or above the page. The next one removes it first, so that the same text is announced again. */
let copyMessage: ChildNode | null = null;

function showCopyStatus(text: string): void {
  copyMessage = document.createTextNode(text);
  status.replaceChildren(copyMessage);
}

/** Says what a copy did. During a run that is above the page, as the progress in the run bar would replace it. */
function sayCopied(text: string): void {
  if (state.running) copyMessage = showMessage('info', text);
  else showCopyStatus(text);
}

/** Copies these cells, of which `rows` rows are below the headings. `instead` is the button to use if the browser refuses. */
async function copyTable(cells: OutputValue[][], rows: number, instead: 'Save data' | 'Save solution'): Promise<void> {
  copyMessage?.remove();
  copyMessage = null;
  if (!rows) return sayCopied('There are no rows to copy.');
  try {
    // it is missing on a page that is not https or localhost
    await navigator.clipboard.writeText(textFromCells(cells));
  } catch {
    copyMessage = showMessage('error', `The browser didn't allow copying. Use ${instead} instead.`);
    return;
  }
  sayCopied(`Copied ${counted(rows, 'row')}. Paste ${rows === 1 ? 'it' : 'them'} into Excel.`);
}

$('data-copy').addEventListener('click', () => {
  const cells = gridCells(state.grid);
  void copyTable(cells, cells.length - 1, 'Save data');
});

// ---------------------------------------------------------------- parameters tab

function renderCategoryLists(): void {
  for (const role of ['input', 'output'] as const) {
    const container = $(role === 'input' ? 'input-categories' : 'output-categories');
    const names = parameterList(state.params[role === 'input' ? 'INPUT_CATEGORIES' : 'OUTPUT_CATEGORIES']);
    const none = `None. Choose ${role === 'input' ? 'Input' : 'Output'} in the Use column as row above a column of the data table.`;
    $(role === 'input' ? 'model-inputs' : 'model-outputs').textContent = names.length ? names.join(', ') : none;
    const heading = el('tr', {}, el('th', { scope: 'rowgroup', colspan: 3, id: `${role}-marks` }, role === 'input' ? 'Inputs' : 'Outputs'));
    if (!names.length) {
      container.replaceChildren(heading, el('tr', {}, el('td', { className: 'muted none', colspan: 3 }, none)));
      continue;
    }
    container.replaceChildren(
      heading,
      ...names.map((name) =>
        el(
          'tr',
          {},
          el('th', { scope: 'row' }, name),
          ...(['NON_DISCRETIONARY_CATEGORIES', 'WEAKLY_DISPOSAL_CATEGORIES'] as const).map((flag) =>
            el(
              'td',
              {},
              el('input', {
                type: 'checkbox',
                'data-flag': flag,
                'data-category': name,
                checked: hasFlag(state.params, flag, name),
                'aria-label': `${name} is ${flag === 'NON_DISCRETIONARY_CATEGORIES' ? 'non-discretionary' : 'weakly disposable'}`,
              }),
            ),
          ),
        ),
      ),
    );
  }
}

for (const id of ['input-categories', 'output-categories']) {
  $(id).addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    if (!input.dataset.flag) return;
    state.params = setFlag(state.params, input.dataset.flag as CategoryFlag, input.dataset.category!, input.checked);
    renderChanges();
  });
}

const options = $('options');

/** The control of each option that can be blocked, and the element below it for the reason. */
const REASON_PLACES: Record<BlockedOption, readonly [control: string, id: string]> = {
  multiplier: ['input[value="multi"]', 'multiplier-why'],
  twoPhase: ['input[value="MAXIMIZE_SLACKS"]', 'two-phase-why'],
  superEfficiency: ['input[value="USE_SUPER_EFFICIENCY"]', 'super-efficiency-why'],
};

/** Shows a reason below a control and links it, or takes it away. */
function showReason(control: string, id: string, reason: string | undefined): void {
  $(id).textContent = reason ?? '';
  $(id).hidden = reason === undefined;
  const input = options.querySelector<HTMLInputElement>(control)!;
  if (reason === undefined) input.removeAttribute('aria-describedby');
  else input.setAttribute('aria-describedby', id);
}

function renderOptions(): void {
  const p = state.params;
  const rts = returnsToScale(p);
  const off = unavailable(p);
  for (const box of options.querySelectorAll<HTMLInputElement>('input[name="rts"]')) box.checked = rts.includes(box.value as ReturnsToScale);
  for (const radio of options.querySelectorAll<HTMLInputElement>('input[name="orientation"]')) {
    radio.checked = radio.value === p.ORIENTATION;
    if (radio.value === 'non') {
      radio.disabled = off.nonOriented;
      radio.closest('label')!.hidden = off.nonOriented;
    }
  }
  for (const radio of options.querySelectorAll<HTMLInputElement>('input[name="form"]')) {
    radio.checked = radio.value === p.DEA_FORM;
    if (radio.value === 'multi') radio.disabled = off.multiplier;
  }
  for (const box of options.querySelectorAll<HTMLInputElement>('input[name="flag"]')) {
    const name = box.value as 'MAXIMIZE_SLACKS' | 'USE_SUPER_EFFICIENCY' | 'PEEL_THE_ONION';
    box.checked = p[name] !== '';
    box.disabled = name === 'MAXIMIZE_SLACKS' ? off.twoPhase : name === 'USE_SUPER_EFFICIENCY' ? off.superEfficiency : false;
  }
  // SBM has only one form, so there is nothing to compare
  const sbm = isSbm(p);
  $('form-note').hidden = sbm;
  if (sbm) $('form').removeAttribute('aria-describedby');
  else $('form').setAttribute('aria-describedby', 'form-note');
  const reasons = blockedReasons(p);
  for (const [option, [control, id]] of Object.entries(REASON_PLACES) as [BlockedOption, readonly [string, string]][]) showReason(control, id, reasons[option]);
  // a loaded file can have it without SBM: the run then stops, and the Measure can be in the closed section
  showReason('input[value="non"]', 'non-oriented-why', p.ORIENTATION === 'non' && !sbm ? 'Needs SBM: choose it as the Measure under Advanced options' : undefined);
  for (const radio of options.querySelectorAll<HTMLInputElement>('input[name="measure"]')) radio.checked = radio.value === (pyStrip(p.MODEL_TYPE) || 'radial');
  for (const radio of options.querySelectorAll<HTMLInputElement>('input[name="missing"]')) radio.checked = radio.value === p.MISSING_VALUES;
  const tolerance = $<HTMLInputElement>('tolerance');
  if (tolerance.value !== p.MULTIPLIER_MODEL_TOLERANCE) tolerance.value = p.MULTIPLIER_MODEL_TOLERANCE;
  $('categorical').textContent = p.CATEGORICAL_CATEGORY || 'none';
}

options.addEventListener('change', (event) => {
  const input = event.target as HTMLInputElement | HTMLSelectElement;
  let p = state.params;
  switch (input.name || input.id) {
    case 'rts':
      p = setReturnsToScale(p, input.value as ReturnsToScale, (input as HTMLInputElement).checked);
      break;
    case 'orientation':
      p = { ...p, ORIENTATION: input.value };
      break;
    case 'form':
      p = setForm(p, input.value as 'env' | 'multi');
      break;
    case 'flag':
      p = { ...p, [input.value]: (input as HTMLInputElement).checked ? 'yes' : '' };
      break;
    case 'measure':
      p = setMeasure(p, input.value as 'radial' | 'SBM');
      break;
    case 'missing':
      p = { ...p, MISSING_VALUES: input.value };
      break;
    default:
      return;
  }
  state.params = p;
  renderOptions();
  renderChanges();
});
// pyDEA stores the tolerance as typed, on every keystroke; the run checks it
$<HTMLInputElement>('tolerance').addEventListener('input', (event) => {
  state.params = { ...state.params, MULTIPLIER_MODEL_TOLERANCE: (event.target as HTMLInputElement).value };
  renderChanges();
});

/** After the data or the chosen columns changed. */
function renderAfterCategories(): void {
  updateColumnStatus();
  renderCategoryLists();
  renderOptions();
  renderChanges();
}

// loading and saving parameters (pyDEA's ParamsFrame)

$<HTMLInputElement>('params-file').addEventListener('change', async (event) => {
  const input = event.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = '';
  if (!files.length) return;
  const load = newLoad();
  try {
    await loadParameters(files, load);
  } finally {
    load.finish();
  }
});

const notInData = (name: string) => `The parameters name <${name}>, which is not in the data.`;

/**
 * Loads a parameters file. With its data file, it is one load, which replaces
 * an earlier one. Alone, it waits for data that is still loading, and is then
 * used as if it had been chosen afterwards. A later choice of data or of a
 * parameters file takes its place; the user is told, unless they chose another
 * parameters file.
 */
async function loadParameters(files: File[], load: Load): Promise<void> {
  // an .xls file can't be read, but it is no parameters file: loading it says what to do
  const isData = (f: File) => ['.xlsx', '.csv', '.xls'].includes(fileExtension(f.name).toLowerCase());
  // a data file can have no extension (pyDEA reads it by its content), so a
  // .txt file is taken as the parameters file first
  const others = files.filter((f) => !isData(f));
  const paramsFile = others.find((f) => fileExtension(f.name).toLowerCase() === '.txt') ?? others[0];
  const withoutData = $<HTMLInputElement>('load-without-data').checked;
  if (!paramsFile) return void showMessage('error', 'Choose a parameters file (a text file), with its data file if you want to load both.');
  let loaded: Parameters;
  try {
    loaded = readParametersFile(paramsFile.name, await readFile(paramsFile));
  } catch (error) {
    return reportError(error, `Could not read ${paramsFile.name}`);
  }
  const wanted = dataFileName(loaded);
  const selected = files.filter((f) => f !== paramsFile);
  // parameters saved for pasted or typed data name no file: the only data file selected with them is theirs
  const dataFiles = selected.filter((f) => fileExtension(f.name).toLowerCase() !== '.txt');
  const chosen = withoutData ? null : !wanted && dataFiles.length === 1 ? dataFiles[0] : matchDataFile(loaded, selected);
  /** A later choice took its place. The user knows if it was another parameters file. */
  const replaced = () => {
    if (lastParameters > load.order) return;
    showMessage('warning', `The parameters file ${paramsFile.name} was not loaded, because other data was chosen after it. To use it, load it again.`);
  };
  if (!chosen) {
    lastParameters = Math.max(lastParameters, load.order);
    // seen only if there is something to wait for: else the next status comes at once
    if (!isReplaced(load) && lastParameters === load.order) status.textContent = `Waiting for the data before loading ${paramsFile.name}…`;
    await load.earlierFinished;
    if (isReplaced(load) || lastParameters > load.order) return replaced();
  }
  // it was about the parameters being replaced
  showRunError('');
  let params: Parameters;
  /** The names the parameters give that the data does not have; null if they are loaded without data. */
  let missing: string[] | null = null;
  if (withoutData) params = keepDataFields(loaded, state.params);
  else {
    const named = chosenNames(loaded);
    const headings = headerNames(state.grid);
    // without a name, the data on the page is theirs if it has one of their columns
    const current = wanted ? state.dataFile?.name.toLowerCase() === wanted.toLowerCase() : !dataFiles.length && named.some((name) => headings.includes(name));
    if (chosen || current) {
      if (chosen) {
        const loading = loadData(chosen, load, false);
        if (lastLoad === load) lastParameters = Math.max(lastParameters, load.order);
        if (!(await loading)) return isReplaced(load) ? replaced() : undefined;
      }
      params = { ...fitToHeadings(loaded, named), DATA_FILE: chosen ? chosen.name : (state.dataFile?.name ?? '') };
      // not the categorical variable, which normalizeLoaded warns about
      missing = missingFromData(loaded, categoryNames(state.grid));
    } else {
      let help = `To load both, select the parameters file and ${wanted || 'its data file'} together.`;
      if (!wanted && dataFiles.length) help = "The parameters don't say which of the selected files is theirs. To load both, select the parameters file with only its data file.";
      else if (!wanted && named.length && headings.some(Boolean)) help = `The data on the page has none of the columns that the parameters name. ${help}`;
      showMessage('warning', `Cannot load data file: ${loaded.DATA_FILE.trim() || '(none named)'}. Parameters will be loaded without data. ${help}`);
      params = keepDataFields(loaded, state.params);
    }
  }
  // without data, the choices and restrictions on the page stay, and the file may not have them
  const keptUnsaved = !missing && choicesUnsaved() && hasChoices(currentParams());
  const categories = categoryNames(state.grid);
  /** What the file says about the data that is not used, for the warning. */
  const unused = missing ? [...missing.map(notInData), ...unusedMarks(loaded, params, missing)] : [];
  // with the data kept, the weights editor stays as it is, with lines not validated yet, as in pyDEA
  if (missing) {
    // the file's choices replace those that were kept
    keptMessage?.remove();
    keptMessage = null;
    // it shows every restriction of the file, also one that can't be used
    for (const { name } of RESTRICTION_KINDS) state.weightTexts[name] = restrictionsText(params[name]);
    state.storedTexts = { ...state.weightTexts };
    state.weightLines = null;
  }
  const normalized = normalizeLoaded(params, categories);
  for (const warning of normalized.warnings) showMessage('warning', warning);
  state.params = normalized.params;
  state.paramsFile = paramsFile.name;
  $('params-file-name').textContent = `Parameters loaded from file: ${paramsFile.name}`;
  showChoices();
  if (missing) {
    checkWeights();
    unused.push(...describeUnusableRestrictions(state.params, new Set(columnNames(state.grid))));
    unused.push(...describeNamedColumns(chosenNames(loaded)));
    if (unused.length) showMessage('warning', el('div', {}, ...unused.map((line) => el('div', {}, line))));
  }
  markOptionsSaved();
  if (!keptUnsaved) markChoicesSaved();
  status.textContent = `Loaded parameters from ${paramsFile.name}.`;
}

$('params-save').addEventListener('click', () => {
  validateWeights();
  const params = { ...state.params, DATA_FILE: state.dataFile?.name ?? state.params.DATA_FILE };
  download(state.paramsFile ?? 'parameters.txt', formatParameters(params), MIME.text);
  const lost = unsavableParameters(params);
  // the names of the files are not settings
  const lostSettings = lost.filter((name) => name !== 'DATA_FILE' && name !== 'OUTPUT_FILE');
  const isChoice = (name: ParameterName) => (CATEGORY_AND_DATA_PARAMETERS as readonly ParameterName[]).includes(name);
  if (lostSettings.every(isChoice)) markOptionsSaved();
  if (!lostSettings.some(isChoice)) markChoicesSaved();
  // Undo keeps them saved, if the paste did not change them
  if (beforePaste) {
    const { params, weightTexts, storedTexts } = beforePaste.state;
    const before = storeTypedLines(params, weightTexts, storedTexts);
    if (optionsKey(before) === state.savedOptions) beforePaste.state.savedOptions = state.savedOptions;
    if (choicesKey(before) === state.savedChoices) beforePaste.state.savedChoices = state.savedChoices;
  }
  if (lost.length) {
    // a value that starts with a space or a tab is read back empty
    const spaced = (name: ParameterName) => /^[ \t]/.test(params[name]);
    const reasons = [
      { names: lost.filter((name) => !spaced(name)), why: 'contains a line break, or a # after a }' },
      { names: lost.filter(spaced), why: 'starts with a space' },
    ].flatMap(({ names, why }) => (names.length ? [`${names.map((name) => `<${name}>`).join(', ')} ${why}`] : []));
    showMessage(
      'warning',
      `The parameters file can't be loaded again in full: ${reasons.join(', and ')}, which the file format can't hold. Rename the category or the data file, then save again.`,
    );
  }
  savedWarning?.remove();
  // Undo must not bring back the one about an earlier file
  if (beforePaste) beforePaste.savedWarning = null;
  const unusable = describeUnusableRestrictions(params, new Set(columnNames(state.grid)));
  savedWarning = unusable.length ? showMessage('warning', el('div', {}, ...unusable.map((line) => el('div', {}, line)))) : null;
});

// ---------------------------------------------------------------- weights editor

/** A box's lines that can't be used, with the reasons. */
function weightErrors(kind: RestrictionKind): HTMLElement[] {
  return (state.weightLines?.[kind] ?? []).flatMap((line, i) => (line.error ? [el('li', {}, `Line ${i + 1}: ${line.error}`)] : []));
}

/** Whether a line is marked. */
function hasMarks(): boolean {
  return state.weightLines !== null && Object.values(state.weightLines).some((lines) => lines.some((l) => l.error));
}

/** The warning beside Run, as long as a line is marked. */
function renderWeightsNotice(): void {
  const text = hasMarks() ? "Some of the weight restrictions can't be used. Run stops until they are corrected or deleted. For details, see the Weights editor tab." : '';
  const notice = $('weights-warning');
  // it is announced when it is written, so not again while it stays the same
  if (notice.textContent !== text) notice.textContent = text;
}

function renderWeights(): void {
  const container = $('weights');
  container.replaceChildren(
    ...RESTRICTION_KINDS.map(({ name, label, example }) => {
      const id = `weights-${name}`;
      const errors = weightErrors(name);
      const textarea = el('textarea', {
        id,
        rows: 5,
        spellcheck: 'false',
        wrap: 'off',
        'data-kind': name,
        'aria-describedby': `${id}-example ${id}-errors`,
        'aria-invalid': String(errors.length > 0),
      });
      textarea.value = state.weightTexts[name];
      return el(
        'div',
        { className: 'field weights' },
        el('label', { for: id }, `Enter ${label} weight restrictions:`),
        el('span', { id: `${id}-example`, className: 'muted small' }, `e.g. ${example}`),
        textarea,
        el('ul', { id: `${id}-errors`, className: 'errors' }, ...errors),
      );
    }),
  );
  const tab = $('tab-weights');
  const anySet = RESTRICTION_KINDS.some(({ name }) => state.params[name] !== '');
  tab.textContent = anySet ? 'Weights editor*' : 'Weights editor';
  renderWeightsNotice();
}

$('weights').addEventListener('input', (event) => {
  const textarea = event.target as HTMLTextAreaElement;
  const kind = textarea.dataset.kind as RestrictionKind;
  state.weightTexts[kind] = textarea.value;
  renderChanges();
  if (!state.weightLines) return;
  // the marks go with their lines; the box itself stays as it is, with the focus
  state.weightLines[kind] = followEdit(state.weightLines[kind], textarea.value);
  const errors = weightErrors(kind);
  $(`weights-${kind}-errors`).replaceChildren(...errors);
  textarea.setAttribute('aria-invalid', String(errors.length > 0));
  renderWeightsNotice();
});

/** Copies the lines that the user changed into the parameters, also those that can't be used. */
function storeWeights(): void {
  state.params = storeTypedLines(state.params, state.weightTexts, state.storedTexts);
  state.storedTexts = { ...state.weightTexts };
}

/** pyDEA's on_validate_weights: stores the typed lines and marks those that can't be used. Returns whether all can be used. */
function validateWeights(): boolean {
  storeWeights();
  return checkWeights();
}

/**
 * Marks the lines that can't be used, and returns whether all can (pyDEA's
 * check_lines). With `markedOnly`, only the lines that carry a mark are checked.
 */
function checkWeights(markedOnly = false): boolean {
  const names = columnNames(state.grid);
  // until there are an input and an output, a run asks for them first, so no
  // line is marked because its column is not chosen
  const chosen = [...(chosenCategories(state.params) ?? names)];
  const lines = {} as Record<RestrictionKind, CheckedLine[]>;
  for (const { name } of RESTRICTION_KINDS) {
    lines[name] = checkRestrictions(state.weightTexts[name], name, names, chosen).lines;
    if (markedOnly) lines[name] = lines[name].map((line, i) => (state.weightLines?.[name][i]?.error ? line : { text: line.text }));
  }
  state.weightLines = lines;
  const active = document.activeElement as HTMLTextAreaElement | null;
  const focusedKind = active?.dataset.kind;
  renderWeights();
  if (focusedKind) document.querySelector<HTMLTextAreaElement>(`textarea[data-kind="${focusedKind}"]`)?.focus();
  return !hasMarks();
}

$('validate-weights').addEventListener('click', () => {
  const ok = validateWeights();
  status.textContent = ok ? 'The weight restrictions are valid.' : "Some weight restrictions can't be used.";
});

// ---------------------------------------------------------------- run

runButton.addEventListener('click', () => void run());
cancelButton.addEventListener('click', () => {
  client.cancel();
  status.textContent = 'Cancelled.';
});
/** When the focus was last moved to Cancel. */
let cancelFocused = -Infinity;
// the focus goes from one to the other, and a key that is held down, or pressed
// twice on Run, must not press that one too
for (const button of [runButton, cancelButton]) {
  let ignored = false;
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (!event.repeat) ignored = button === cancelButton && performance.now() - cancelFocused < 500;
    if (ignored || (event.repeat && event.key === 'Enter')) event.preventDefault();
  });
  // the space bar presses a button when it is let go
  button.addEventListener('keyup', (event) => {
    if (ignored && event.key === ' ') event.preventDefault();
    ignored = false;
  });
}

/** Whether a dialog is open. The focus goes back to where it was opened when it closes. */
const dialogIsOpen = (): boolean => document.querySelector('dialog[open]') !== null;

/** Whether the focus is on Run or Cancel, or nowhere: if not, the user moved it, and it stays. */
function focusIsAtRun(): boolean {
  if (dialogIsOpen()) return false;
  const active = document.activeElement;
  return !active || active === document.body || active === runButton || active === cancelButton;
}

/** Moves the focus. Run, Cancel and the error are always in view, so the page doesn't scroll for them. */
function moveFocus(element: HTMLElement): void {
  element.focus({ preventScroll: document.querySelector('.run-bar')!.contains(element) });
}

const openResultTab = () => document.querySelector<HTMLElement>('#solution-view [role="tab"][aria-selected="true"]');
const runErrorText = (): HTMLElement => document.querySelector<HTMLElement>('#run-error .run-error-text')!;

async function run(): Promise<void> {
  if (state.running) return;
  showRunError('');
  // pyDEA's order
  let problem = nameProblems(state.grid) ?? chosenColumnProblem(state.grid, state.roles) ?? badChosenCells(state.grid, state.roles);
  if (!problem) {
    validateWeights();
    // here as well as in the run itself, which is not given the columns that can't be used
    problem = describeRestrictionProblems(state.params, new Set(columnNames(state.grid)));
  }
  if (problem) {
    status.textContent = 'The run stopped with an error.';
    showRunError(problem);
    return moveFocus(runErrorText());
  }
  // only now, as the messages can still apply when a run is stopped
  clearMessages();
  const input = gridToInput(state.grid);
  const dataFile = state.dataFile?.name ?? '';
  const params: Parameters = { ...state.params, DATA_FILE: dataFile || state.params.DATA_FILE };
  // of now, as the table and the options can change while it runs
  const categories = [...parameterList(params.INPUT_CATEGORIES), ...parameterList(params.OUTPUT_CATEGORIES)];
  const categorical = pyStrip(params.CATEGORICAL_CATEGORY);
  if (categorical) categories.push(categorical);
  const key = { data: dataKey(state.grid, categories), settings: settingsKey(params) };
  state.running = true;
  cancelButton.disabled = false;
  // before Run is disabled, as a button loses the focus when it is
  moveFocus(cancelButton);
  cancelFocused = performance.now();
  runButton.disabled = true;
  /** Where the focus goes at the end. */
  let next: () => HTMLElement = () => runButton;
  progress.value = 0;
  status.textContent = 'Solving…';
  const started = performance.now();
  try {
    const result = await client.request(
      'run',
      { input, params },
      {
        onProgress: (done, total) => {
          progress.value = done / total;
          status.textContent = `Solving: ${done} of ${total} LPs`;
        },
      },
    );
    progress.value = 1;
    // the solution keeps the parameters and data file of the run; options changed meanwhile stay as they are
    state.solution = { sheets: result.sheets, params, dataFile, saved: false, categories, key };
    // the results are drawn again: who is in them stays on the tab with the same name
    const openTab = $('solution-view').contains(document.activeElement) ? openResultTab()?.textContent : undefined;
    renderSolutionTab(openTab ?? undefined);
    // a user who is on the Data tab stays there, also in a dialog, which during a
    // run can only be one of that tab; the status and the other tab's * say that there are results
    if (!dialogIsOpen() && !$('panel-data').contains(document.activeElement)) mainTabs.select($('tab-solution'));
    next = () => openResultTab() ?? $('tab-solution');
    status.textContent = `Solved ${result.models} ${result.models === 1 ? 'model' : 'models'} in ${((performance.now() - started) / 1000).toFixed(1)} s.`;
    for (const warning of result.warnings) showMessage('warning', warning);
    for (const error of result.errors) showMessage('error', error);
  } catch (error) {
    progress.value = 0;
    if (error instanceof DOMException && error.name === 'AbortError') status.textContent = 'Cancelled.';
    else {
      status.textContent = 'The run stopped with an error.';
      showRunError(withPlace(errorText(error, 'The run failed')));
      next = runErrorText;
    }
  } finally {
    state.running = false;
    runButton.disabled = false;
    if (focusIsAtRun()) moveFocus(next());
    cancelButton.disabled = true;
  }
}

// ---------------------------------------------------------------- solution tab

const CHANGED = { data: 'the data', settings: 'the settings', both: 'the data and the settings' };

/** The settings as a run would use them, also with restrictions not validated yet. */
const currentParams = (): Parameters => storeTypedLines(state.params, state.weightTexts, state.storedTexts);

/** Whether the options are not those last saved or loaded. */
const optionsUnsaved = (): boolean => optionsKey(currentParams()) !== state.savedOptions;

/** Whether the choices of columns or the restrictions are not those last saved or loaded. */
const choicesUnsaved = (): boolean => choicesKey(currentParams()) !== state.savedChoices;

/** After the options were saved or loaded. */
function markOptionsSaved(): void {
  state.savedOptions = optionsKey(currentParams());
}

/** After the choices and restrictions were saved or loaded, or cleared for other data. */
function markChoicesSaved(): void {
  state.savedChoices = choicesKey(currentParams());
}

/** Whether there are columns chosen or weight restrictions, also typed ones. */
const hasChoices = (params: Parameters): boolean => chosenNames(params).length > 0 || RESTRICTION_KINDS.some(({ name }) => params[name] !== '');

/** What is on under Advanced options, in its heading, so that it is known while the section is closed. */
function renderAdvancedHeading(): void {
  const on = advancedOptions(currentParams());
  $('advanced-on').textContent = on.length ? `On: ${on.join(', ')}` : 'None on';
}

/** After any change of the data or the settings, also of a typed restriction. */
function renderChanges(): void {
  dropUndo();
  renderAdvancedHeading();
  renderOutOfDate();
}

/** The notice above the results, as long as the data or the settings are not those of the run. */
function renderOutOfDate(): void {
  const { solution } = state;
  const change =
    solution &&
    changeSince(solution.key, {
      data: dataKey(state.grid, solution.categories),
      settings: settingsKey(currentParams()),
    });
  const text = change ? ` You changed ${CHANGED[change]} after this run. Press Run to update them.` : '';
  const notice = $('solution-notice');
  // it is announced when it is written, so not again while it stays the same
  if ((notice.querySelector('span')?.textContent ?? '') === text) return;
  notice.replaceChildren(...(text ? [el('p', { className: 'out-of-date' }, el('strong', {}, 'These results are out of date.'), el('span', {}, text))] : []));
}

/** The line with the advanced options of the run, not of the settings now. */
function renderUsedOptions(): void {
  const used = state.solution ? advancedOptions(state.solution.params) : [];
  const line = $('solution-options');
  line.hidden = !used.length;
  line.textContent = used.length ? `Advanced options used: ${used.join(', ')}` : '';
}

/** `openTab` is the result tab to open, if there is one with this name. */
function renderSolutionTab(openTab?: string): void {
  const solution = state.solution;
  renderSolution($('solution-view'), solution?.sheets ?? [], openTab);
  renderUsedOptions();
  renderOutOfDate();
  $<HTMLButtonElement>('solution-save').disabled = !solution;
  $<HTMLButtonElement>('solution-copy').disabled = !solution;
  $('solution-data-file').textContent = solution ? `Data from file: ${solution.dataFile || '(typed in the table)'}` : '';
  $('tab-solution').textContent = solution && !solution.saved ? 'Solution*' : 'Solution';
  $('solution-status').textContent = solution ? (solution.saved ? 'Solution saved' : 'Solution loaded') : '';
}

const solutionFormat = () => document.querySelector<HTMLInputElement>('input[name="solution-format"]:checked')!.value as 'xlsx' | 'csv';
function renderCsvStyle(): void {
  const csv = solutionFormat() === 'csv';
  $('csv-style-label').hidden = !csv;
  $('csv-style-help').hidden = !csv;
}
for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="solution-format"]')) radio.addEventListener('change', renderCsvStyle);

$('solution-save').addEventListener('click', async () => {
  const solution = state.solution;
  if (!solution) return;
  const format = solutionFormat();
  const csvStyle = $<HTMLSelectElement>('csv-style').value as CsvStyle;
  $('solution-status').textContent = 'Saving solution to file...';
  try {
    // the GUI names the file after the data file (OUTPUT_FILE is for the command line)
    const file = await client.request('solutionFile', { sheets: solution.sheets, params: { ...solution.params, OUTPUT_FILE: '' }, format, csvStyle });
    download(file.fileName, file.bytes, file.format === 'xlsx' ? MIME.xlsx : MIME.zip);
    solution.saved = true;
    renderSolutionTab();
  } catch (error) {
    $('solution-status').textContent = '';
    reportError(error, 'Could not save the solution');
  }
});

$('solution-copy').addEventListener('click', () => {
  const table = openTable();
  if (table) void copyTable(screenTableCells(table), table.rows.length, 'Save solution');
});

// ---------------------------------------------------------------- printing

/**
 * What is printed: the open table with all its rows, instead of the page
 * (style.css). It is a copy, so that the page, with its typing and its
 * scrolling, is left alone, also if a run ends before the printing does.
 */
function printedPage(): Node[] {
  if ($('panel-solution').hidden) return [el('p', {}, $('data-file-name').textContent), el('h2', {}, 'Data'), ...columnBlocks(table.printed())];
  const details = [$('solution-options'), ...$('solution-notice').children].filter((line) => !(line as HTMLElement).hidden);
  const copies = details.map((line) => el('p', { className: line.className }, ...line.cloneNode(true).childNodes));
  return [el('p', {}, $('solution-data-file').textContent), ...printedSolution(copies)];
}

/** The focus and the scrolling before printing: a browser can lose them, as the page is hidden on paper. */
let beforePrint: { focused: HTMLElement | null; x: number; y: number } | null = null;

window.addEventListener('beforeprint', () => {
  // it can come twice
  beforePrint ??= { focused: document.activeElement as HTMLElement | null, x: window.scrollX, y: window.scrollY };
  $('print-view').replaceChildren(...printedPage());
});
window.addEventListener('afterprint', () => {
  $('print-view').replaceChildren();
  if (!beforePrint) return;
  const { focused, x, y } = beforePrint;
  beforePrint = null;
  if (document.activeElement === document.body) focused?.focus({ preventScroll: true });
  window.scrollTo(x, y);
});
// it can also come late, when the user has gone on: then the page isn't moved
for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, () => (beforePrint = null), { capture: true, passive: true });

// pyDEA asks before quitting with an unsaved solution
window.addEventListener('beforeunload', (event) => {
  if (state.dataModified || (state.solution && !state.solution.saved) || optionsUnsaved() || choicesUnsaved()) event.preventDefault();
});

// ---------------------------------------------------------------- start

renderTable();
renderFileName();
renderAfterCategories();
renderWeights();
renderSolutionTab();
renderCsvStyle();
