/**
 * pyDEA's run parameters (pyDEA/core/data_processing/parameters.py) and the
 * helpers that read them (pyDEA/core/utils/dea_utils.py). Reading and writing
 * the parameters text file is phase 4 (src/io/).
 */

/** pyDEA's VALID_PARAM_NAMES, in its order. */
export const PARAMETER_NAMES = [
  'DATA_FILE',
  'INPUT_CATEGORIES',
  'OUTPUT_CATEGORIES',
  'DEA_FORM',
  'RETURN_TO_SCALE',
  'ORIENTATION',
  'NON_DISCRETIONARY_CATEGORIES',
  'WEAKLY_DISPOSAL_CATEGORIES',
  'USE_SUPER_EFFICIENCY',
  'ABS_WEIGHT_RESTRICTIONS',
  'VIRTUAL_WEIGHT_RESTRICTIONS',
  'PRICE_RATIO_RESTRICTIONS',
  'MAXIMIZE_SLACKS',
  'MULTIPLIER_MODEL_TOLERANCE',
  'OUTPUT_FILE',
  'CATEGORICAL_CATEGORY',
  'PEEL_THE_ONION',
  'MODEL_TYPE',
  'MISSING_VALUES',
] as const;

export type ParameterName = (typeof PARAMETER_NAMES)[number];
export type Parameters = Record<ParameterName, string>;

/** Every parameter starts as an empty string, as in pyDEA's Parameters(). */
export function emptyParameters(): Parameters {
  return Object.fromEntries(PARAMETER_NAMES.map((name) => [name, ''])) as Parameters;
}

/** Parameters with the given values, the rest empty. */
export function makeParameters(values: Partial<Record<string, string>>): Parameters {
  const params = emptyParameters();
  for (const name of PARAMETER_NAMES) {
    const value = values[name];
    if (value !== undefined) params[name] = value;
  }
  return params;
}

/**
 * pyDEA's Parameters.get_list_of_parameters: the value split on ';', each
 * part stripped, empty parts dropped, in the order written, with repeated ones.
 */
export function parameterItems(value: string): string[] {
  return value.split(';').map(pyStrip).filter(Boolean);
}

/**
 * pyDEA's Parameters.get_set_of_parameters: the same, but pyDEA returns a
 * set, so duplicates go; webDEA keeps the first occurrence of each, in the
 * user's order (pyDEA's set order follows Python's string hashing, see
 * docs/differences.md).
 */
export function parameterList(value: string): string[] {
  return [...new Set(parameterItems(value))];
}

/** An option such as MAXIMIZE_SLACKS is on when its value is any non-empty string (pyDEA tests the string's truth). */
export function isOn(value: string): boolean {
  return value !== '';
}

export type ReturnsToScale = 'CRS' | 'VRS' | 'NIRS' | 'NDRS';
export const RETURNS_TO_SCALE: readonly ReturnsToScale[] = ['CRS', 'VRS', 'NIRS', 'NDRS'];

/** The values of MISSING_VALUES (pyDEA's MISSING_VALUES_OPTIONS). */
export const MISSING_VALUES_OPTIONS = ['leave out', 'dummy values'] as const;
export type MissingValues = (typeof MISSING_VALUES_OPTIONS)[number];

/**
 * pyDEA's dea_utils.parse_missing_values: empty (parameter files written
 * before the parameter existed) means 'leave out'. With complete data both
 * values give the same run; missing-values.ts applies them.
 */
export function parseMissingValues(value: string): MissingValues {
  const text = pyStrip(value).toLowerCase();
  if (text === '') return 'leave out';
  const option = MISSING_VALUES_OPTIONS.find((o) => o === text);
  if (option) return option;
  throw new DeaError(`Parameter MISSING_VALUES must be ${MISSING_VALUES_OPTIONS.join(' or ')}, not <${text}>`);
}

/** An error pyDEA reports to the user (its CLI prints the message, the GUI shows it). */
export class DeaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeaError';
  }
}

/**
 * pyDEA's dea_utils.parse_returns_to_scale: one or more of CRS, VRS, NIRS and
 * NDRS separated by ';', case ignored; the old value `both` means CRS and VRS.
 * Returned in the order CRS, VRS, NIRS, NDRS.
 */
export function parseReturnsToScale(value: string): ReturnsToScale[] {
  const chosen = new Set<ReturnsToScale>();
  for (const part of value.split(';')) {
    const element = pyStrip(part);
    if (!element) continue;
    if (element.toLowerCase() === 'both') {
      chosen.add('CRS').add('VRS');
      continue;
    }
    const rts = RETURNS_TO_SCALE.find((r) => element.toUpperCase() === r);
    if (!rts) {
      throw new DeaError(
        `Unexpected value <${element}> of parameter <RETURN_TO_SCALE>. Allowed values are ${RETURNS_TO_SCALE.join(', ')}, separated by semicolons`,
      );
    }
    chosen.add(rts);
  }
  if (chosen.size === 0) {
    throw new DeaError(`Parameter <RETURN_TO_SCALE> must name at least one returns to scale: ${RETURNS_TO_SCALE.join(', ')}`);
  }
  return RETURNS_TO_SCALE.filter((r) => chosen.has(r));
}

/** Python's str.strip() for the whitespace that occurs in parameter files. */
export function pyStrip(text: string): string {
  return text.replace(/^[\s\u001c-\u001f\u0085]+|[\s\u001c-\u001f\u0085]+$/g, '');
}

const PY_FLOAT = /^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/;
const PY_FLOAT_SPECIAL = /^[+-]?(?:inf|infinity|nan)$/i;

const UNICODE_DIGIT = /\p{Nd}/u;

/**
 * Python reads any Unicode decimal digit (such as '１' or '١') as its value.
 * Unicode encodes each script's digits 0 to 9 in one contiguous run, so a
 * digit's value is its distance from the start of its run of digits, modulo
 * 10 (some runs hold several sets, such as the mathematical digits).
 */
function asciiDigit(digit: string): string {
  const code = digit.codePointAt(0)!;
  let start = code;
  while (UNICODE_DIGIT.test(String.fromCodePoint(start - 1))) start--;
  return String((code - start) % 10);
}

/**
 * Python's float(text): decimal and exponent notation with optional
 * underscores between digits, inf, infinity and nan in any case, and
 * surrounding whitespace. Digits may be any Unicode decimal digits.
 * Anything else raises the error Python raises.
 */
export function pyFloat(text: string): number {
  const s = pyStrip(text).replace(/[^\x00-\x7f]/gu, (c) => (UNICODE_DIGIT.test(c) ? asciiDigit(c) : c));
  if (PY_FLOAT.test(s)) return Number(s.replace(/_/g, ''));
  if (PY_FLOAT_SPECIAL.test(s)) {
    const negative = s.startsWith('-');
    if (/nan/i.test(s)) return Number.NaN;
    return negative ? -Infinity : Infinity;
  }
  throw new DeaError(`could not convert string to float: ${pyRepr(text)}`);
}

/** Python's repr() of a string, for messages that quote one. */
export function pyRepr(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  const escaped = text.replace(/\\/g, '\\\\').replace(quote === "'" ? /'/g : /"/g, `\\${quote}`);
  return quote + escaped + quote;
}

/** pyDEA's CATEGORICAL_AND_DATA_FIELDS: the parameters that name data columns or files. */
export const CATEGORY_AND_DATA_PARAMETERS = [
  'DATA_FILE',
  'INPUT_CATEGORIES',
  'OUTPUT_CATEGORIES',
  'NON_DISCRETIONARY_CATEGORIES',
  'WEAKLY_DISPOSAL_CATEGORIES',
  'ABS_WEIGHT_RESTRICTIONS',
  'VIRTUAL_WEIGHT_RESTRICTIONS',
  'PRICE_RATIO_RESTRICTIONS',
  'OUTPUT_FILE',
  'CATEGORICAL_CATEGORY',
] as const satisfies readonly ParameterName[];

/** Whether Python's float() reads the text as a number. */
export function isPyFloat(text: string): boolean {
  try {
    pyFloat(text);
    return true;
  } catch (error) {
    if (error instanceof DeaError) return false;
    throw error;
  }
}

/**
 * pyDEA's dea_utils.validate_category_name: a category name is valid unless
 * Python reads it as a number, it contains ';', or another category has it.
 * The GUI also treats an empty name as no category. Returns the reason a
 * name is not valid, or null if it is.
 */
export function categoryNameProblem(name: string, index: number, categories: readonly string[]): string | null {
  if (name === '') return 'A category needs a name';
  if (isPyFloat(name)) return 'A category name cannot be a number';
  if (name.includes(';')) return 'A category name cannot contain ";"';
  if (categories.some((c, i) => i !== index && c === name)) return 'Another category has this name';
  return null;
}

/**
 * The category in a weight restriction (pyDEA's
 * find_category_name_in_restrictions): the side of `<=` or `>=` that is not
 * a number. If both are, as with a column headed by a number, it is the side
 * that is in `categories`; if both are, the one a run restricts, on the left of
 * `<=` or the right of `>=` (readRestriction in restrictions.ts). Returns its
 * text and position, or null if there is no category.
 */
function restrictionCategory(constraint: string, categories: ReadonlySet<string>): { name: string; start: number } | null {
  const match = /<=|>=/.exec(constraint);
  if (!match) return null;
  const left = constraint.slice(0, match.index);
  const right = constraint.slice(match.index + 2);
  const isCategory = (side: string) => categories.has(pyStrip(side));
  let onRight = isPyFloat(left);
  if (onRight && isPyFloat(right)) onRight = match[0] === '<=' ? !isCategory(left) : isCategory(right) || !isCategory(left);
  const side = onRight ? { text: right, offset: match.index + 2 } : { text: left, offset: 0 };
  const name = pyStrip(side.text);
  if (!name) return null;
  return { name, start: side.offset + side.text.indexOf(name) };
}

/**
 * The categories that a weight restriction names: both of a price ratio, and
 * none if it can't be read. `categories` are the names the data has.
 */
export function restrictionCategories(kind: ParameterName, constraint: string, categories: readonly string[]): string[] {
  const found = restrictionCategory(constraint, new Set(categories));
  if (!found) return [];
  return kind === 'PRICE_RATIO_RESTRICTIONS' ? found.name.split('/').map(pyStrip) : [found.name];
}

/** Renames one category, see renameCategories. */
export function renameCategory(params: Parameters, oldName: string, newName: string): Parameters {
  return renameCategories(params, [[oldName, newName]]);
}

/**
 * pyDEA's Parameters.change_category_names: renames categories, given as
 * [old name, new name], all at once, so that they can also swap names, in every
 * parameter that names categories, also inside weight restrictions and in
 * either part of a price ratio. List values are written back joined by
 * '; ', in their order (pyDEA uses set order, see docs/differences.md).
 * `categories` are the names the data has, besides the old ones in `renames`:
 * they tell a category called by a number from the bound of its restriction.
 */
export function renameCategories(
  params: Parameters,
  renames: readonly (readonly [string, string])[],
  categories: readonly string[] = [],
): Parameters {
  const result = { ...params };
  const newNames = new Map<string, string>();
  for (const [old, name] of renames) if (old !== name && !newNames.has(old)) newNames.set(old, name);
  if (!newNames.size) return result;
  const known = new Set([...categories, ...newNames.keys()]);
  for (const name of CATEGORY_AND_DATA_PARAMETERS) {
    if (name === 'DATA_FILE' || name === 'OUTPUT_FILE') continue;
    if (name === 'CATEGORICAL_CATEGORY') {
      result[name] = newNames.get(params[name]) ?? params[name];
      continue;
    }
    const items = parameterList(params[name]);
    let changed = false;
    const renamed = items.map((item) => {
      if (name === 'INPUT_CATEGORIES' || name === 'OUTPUT_CATEGORIES' || name === 'NON_DISCRETIONARY_CATEGORIES' || name === 'WEAKLY_DISPOSAL_CATEGORIES') {
        const newName = newNames.get(item);
        if (newName === undefined) return item;
        changed = true;
        return newName;
      }
      const found = restrictionCategory(item, known);
      if (!found) return item;
      let replacement: string | undefined;
      if (name === 'PRICE_RATIO_RESTRICTIONS') {
        const parts = found.name.split('/');
        if (parts.length !== 2) return item;
        const [a, b] = parts.map(pyStrip) as [string, string];
        if (newNames.has(a) || newNames.has(b)) replacement = `${newNames.get(a) ?? a}/${newNames.get(b) ?? b}`;
      } else replacement = newNames.get(found.name);
      if (replacement === undefined) return item;
      changed = true;
      return item.slice(0, found.start) + replacement + item.slice(found.start + found.name.length);
    });
    if (changed) result[name] = renamed.join('; ');
  }
  return result;
}
