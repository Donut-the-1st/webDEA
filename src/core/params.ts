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
 * pyDEA's Parameters.get_set_of_parameters: the value split on ';', each
 * part stripped, empty parts dropped. pyDEA returns a set, so duplicates go;
 * webDEA keeps the first occurrence of each, in the user's order (pyDEA's
 * set order follows Python's string hashing, see docs/differences.md).
 */
export function parameterList(value: string): string[] {
  const seen = new Set<string>();
  for (const part of value.split(';')) {
    const item = pyStrip(part);
    if (item) seen.add(item);
  }
  return [...seen];
}

/** An option such as MAXIMIZE_SLACKS is on when its value is any non-empty string (pyDEA tests the string's truth). */
export function isOn(value: string): boolean {
  return value !== '';
}

export type ReturnsToScale = 'CRS' | 'VRS' | 'NIRS' | 'NDRS';
export const RETURNS_TO_SCALE: readonly ReturnsToScale[] = ['CRS', 'VRS', 'NIRS', 'NDRS'];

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
