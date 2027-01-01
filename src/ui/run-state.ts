/**
 * Whether the results on screen still match the data and the settings. Both
 * are turned into keys, which are compared with those of the run, so that
 * undoing a change makes them match again. No DOM, so it is tested in Node.
 */
import { DeaError, isOn, isPyFloat, parameterList, PARAMETER_NAMES, pyFloat, pyStrip } from '../core/params.ts';
import type { Parameters } from '../core/params.ts';
import { chosenCategories, readRestriction } from '../core/restrictions.ts';
import type { RestrictionKind } from '../core/restrictions.ts';
import { nameText } from '../io/read-data.ts';
import { cell, cellKind, dataRowIndices, headerNames } from './grid.ts';
import type { Grid } from './grid.ts';
import { normalizeLoaded, RESTRICTION_KINDS } from './settings.ts';

/** What a restriction means, so that `I1<=.5` and `0.5 >= I1` are the same; its text if it can't be read. */
function restrictionKey(text: string, kind: RestrictionKind, names: ReadonlySet<string>): unknown {
  try {
    const { categories, isLower, bound } = readRestriction(text, kind, names);
    return [categories, isLower, bound];
  } catch (error) {
    if (error instanceof DeaError) return text;
    throw error;
  }
}

/** A key of the settings: the same for the same settings written differently. The names of the files don't count. */
export function settingsKey(params: Parameters): string {
  const categorical = pyStrip(params.CATEGORICAL_CATEGORY);
  const tolerance = params.MULTIPLIER_MODEL_TOLERANCE;
  const p: Record<string, unknown> = {
    // an option it can't read becomes the default, which the page then shows and uses
    ...normalizeLoaded(params, []).params,
    // but these two can't be used, and stop a run
    CATEGORICAL_CATEGORY: categorical,
    MULTIPLIER_MODEL_TOLERANCE: isPyFloat(tolerance) ? String(pyFloat(tolerance)) : `<${tolerance}>`,
  };
  for (const name of ['INPUT_CATEGORIES', 'OUTPUT_CATEGORIES', 'NON_DISCRETIONARY_CATEGORIES', 'WEAKLY_DISPOSAL_CATEGORIES'] as const) {
    p[name] = parameterList(params[name]).sort();
  }
  for (const name of ['MAXIMIZE_SLACKS', 'USE_SUPER_EFFICIENCY', 'PEEL_THE_ONION'] as const) p[name] = isOn(params[name]);
  const names = chosenCategories(params) ?? new Set<string>();
  for (const { name } of RESTRICTION_KINDS) {
    const keys = parameterList(params[name]).map((text) => JSON.stringify(restrictionKey(text, name, names)));
    p[name] = [...new Set(keys)].sort();
  }
  return JSON.stringify(PARAMETER_NAMES.filter((name) => name !== 'DATA_FILE' && name !== 'OUTPUT_FILE').map((name) => p[name]));
}

/**
 * The column that a run is given under this name, or else the first with this
 * heading; undefined if there is none. A column that has the name but lost its
 * heading stops a run, so another with the heading does not stand in for it.
 */
function columnOf(grid: Grid, headings: readonly string[], category: string): number | undefined {
  const holder = grid.names?.findIndex((own) => own?.held && own.name === category) ?? -1;
  const column = holder < 0 ? headings.indexOf(category) : holder;
  return headings[column] === category ? column : undefined;
}

/**
 * A key of the DMU names, and the values of these categories only. Different
 * data never has the same key: JSON keeps texts apart whatever they contain,
 * numbers from texts that can't be read, and both from an empty cell.
 */
export function dataKey(grid: Grid, categories: readonly string[]): string {
  const headings = headerNames(grid);
  const rows = dataRowIndices(grid);
  const names = rows.map((r) => {
    const { name, original } = grid.rows[r]!;
    const text = name.trim();
    // a name from a number cell is not the same name as this text (gridToInput)
    return original !== undefined && nameText(original) === text && typeof original !== 'string' ? [text] : text;
  });
  const value = (text: string) => {
    const kind = cellKind(text);
    if (kind === 'empty') return null;
    return kind === 'invalid' ? text : pyFloat(text);
  };
  const columns = categories.map((category) => {
    const column = columnOf(grid, headings, category);
    return column === undefined ? null : rows.map((r) => value(cell(grid, r, column)));
  });
  return JSON.stringify([names, columns]);
}

export type Change = 'data' | 'settings' | 'both' | null;

/** What changed between the keys of a run and those of now. */
export function changeSince(run: { data: string; settings: string }, now: { data: string; settings: string }): Change {
  const data = run.data !== now.data;
  const settings = run.settings !== now.settings;
  if (data && settings) return 'both';
  return data ? 'data' : settings ? 'settings' : null;
}
