/**
 * The values a run can't use, and pyDEA's message about them
 * (read_data.py: is_bad_value, describe_bad_cells). Here because both the
 * core (runDea) and the page use it; src/io/read-data.ts exports it.
 */
import { formatFloat } from './pyformat.ts';
import { DeaError, pyFloat, pyStrip } from './params.ts';

/** More bad cells than this are only counted. */
const MAX_LISTED = 3;
/** A longer title or value of a cell is cut short where it is shown. */
const MAX_SHOWN_LENGTH = 80;

/** The value of a cell as a message shows it (pyDEA's _shown_text): on one line, and cut short if long. */
export function shownText(text: string): string {
  const line = text
    .split(/[\s\u001c-\u001f\u0085]+/)
    .filter(Boolean)
    .join(' ');
  const characters = [...line];
  return characters.length > MAX_SHOWN_LENGTH ? `${pyStrip(characters.slice(0, MAX_SHOWN_LENGTH - 1).join(''))}\u2026` : line;
}

/** A value as a number: what Python's float() makes of it, or null if it makes none. */
function asNumber(value: string | number): number | null {
  if (typeof value === 'number') return value;
  try {
    return pyFloat(value);
  } catch (error) {
    if (error instanceof DeaError) return null;
    throw error;
  }
}

/** Whether a data value can't be used: it is not missing, and not a finite number of zero or more. */
export function isBadValue(value: string | number | null): boolean {
  if (value === null || (typeof value === 'string' && pyStrip(value) === '')) return false;
  const number = asNumber(value);
  return number === null || !Number.isFinite(number) || number < 0;
}

function describeBadCell(dmu: string, category: string, value: string | number): string {
  const number = asNumber(value);
  if (number === null) return `DMU <${dmu}> has <${shownText(String(value))}> for category <${category}>, which is not a number.`;
  // text is shown as it was typed
  const shown = typeof value === 'string' ? shownText(value) : formatFloat(number);
  const rule = Number.isFinite(number) ? 'Values must not be negative.' : 'Values must be finite numbers.';
  return `DMU <${dmu}> has the value ${shown} for category <${category}>. ${rule}`;
}

/**
 * The bad values in the categories a model uses, row by row: the first
 * three, the number of others, and what to do, or null if there are none.
 * `categories` names each column of values; a row is the DMU's name, then
 * its values, and may end early.
 */
export function describeBadCells(
  categories: readonly string[],
  rows: readonly (readonly (string | number | null)[])[],
  used: readonly string[],
): string | null {
  const cells = rows.flatMap(([dmu, ...values]) =>
    categories.flatMap((category, i) => {
      const value = values[i] ?? null;
      return used.includes(category) && isBadValue(value) ? [{ dmu: String(dmu), category, value: value! }] : [];
    }),
  );
  if (!cells.length) return null;
  const sentences = cells.slice(0, MAX_LISTED).map((cell) => describeBadCell(cell.dmu, cell.category, cell.value));
  const others = cells.length - sentences.length;
  if (others) sentences.push(`There ${others === 1 ? 'is' : 'are'} ${others} more like this.`);
  const bad = [...new Set(categories)].filter((category) => cells.some((cell) => cell.category === category));
  sentences.push(`Correct ${cells.length === 1 ? 'it' : 'them'}, or stop using ${bad.join(', ')}.`);
  return sentences.join(' ');
}
