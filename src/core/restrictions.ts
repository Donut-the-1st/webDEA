/**
 * The rules for weight restrictions: how the text of one is read into its
 * parts, and whether these can be used with the chosen inputs and outputs. A
 * port of pyDEA's weight_restrictions.py. The models use only the bounds that
 * the parts give.
 *
 * Accepted forms: `Cat <= v`, `Cat >= v`, `v <= Cat`, `v >= Cat`, and the
 * same with `A/B` (price ratio) in place of `Cat`.
 */
import { DeaError, isPyFloat, parameterItems, parameterList, pyFloat, pyStrip } from './params.ts';
import type { Parameters } from './params.ts';
import { formatG } from './pyformat.ts';

/** The parameters that hold weight restrictions, and what messages call each kind (pyDEA's RESTRICTION_KINDS). */
const KIND_NAMES = {
  ABS_WEIGHT_RESTRICTIONS: 'Absolute',
  VIRTUAL_WEIGHT_RESTRICTIONS: 'Virtual',
  PRICE_RATIO_RESTRICTIONS: 'Price ratio',
} as const;

export type RestrictionKind = keyof typeof KIND_NAMES;

/** The parts of a weight restriction. */
export interface Restriction {
  kind: RestrictionKind;
  /** One category, or the numerator and the denominator of a price ratio. */
  categories: readonly string[];
  /** Whether it is a lower bound; otherwise it is an upper bound. */
  isLower: boolean;
  bound: number;
}

export type BoundKey = { kind: 'category'; category: string } | { kind: 'ratio'; numerator: string; denominator: string };

export interface Bound {
  key: BoundKey;
  /** null when not given (pyDEA's None). */
  lower: number | null;
  upper: number | null;
}

/** pyDEA's MAX_RESTRICTION_BOUND: HiGHS treats 1e20 or more as infinite. */
export const MAX_RESTRICTION_BOUND = 1e20;

/** pyDEA's parse_restriction_bound. */
function parseBound(text: string, restriction: string): number {
  if (!isPyFloat(text)) throw new DeaError(`Weight restriction <${restriction}> needs a number as its bound, not <${pyStrip(text)}>`);
  const value = pyFloat(text);
  if (!Number.isFinite(value)) throw new DeaError(`Weight restriction <${restriction}> needs a finite number as its bound`);
  if (Math.abs(value) >= MAX_RESTRICTION_BOUND) {
    throw new DeaError(`The bound of weight restriction <${restriction}> is too large for the solver: it must be less than ${formatG(MAX_RESTRICTION_BOUND)}`);
  }
  return value;
}

/**
 * The categories in one side of a restriction (pyDEA's _split_categories). A
 * `/` separates the two of a price ratio, unless the whole side is the name of
 * a category. If it can be both, it is a price ratio among the price ratio
 * restrictions.
 */
function splitCategories(side: string, kind: RestrictionKind, names: ReadonlySet<string>): string[] {
  const categories = side.split('/').map(pyStrip);
  const isRatio = kind === 'PRICE_RATIO_RESTRICTIONS' && categories.length === 2 && categories.every((c) => names.has(c));
  return names.has(side) && !isRatio ? [side] : categories;
}

/**
 * The index of the side that has the category or price ratio (pyDEA's
 * _find_category_side); the other side is its bound. This is the side that
 * names columns of the data. If both do, it is the one whose other side is a
 * number, because a column can be called like the bound. If none does, it is
 * the side that is not a number. The left side is used if that does not decide
 * it. `upper`, the side that is less than the other, is used if both sides name
 * columns and both or none are numbers.
 */
function categorySide(sides: readonly string[], upper: number, kind: RestrictionKind, names: ReadonlySet<string>): number {
  const naming = [upper, 1 - upper].filter((i) => splitCategories(sides[i]!, kind, names).every((c) => names.has(c)));
  const side = naming.find((i) => isPyFloat(sides[1 - i]!)) ?? naming[0];
  return side ?? (isPyFloat(sides[0]!) && !isPyFloat(sides[1]!) ? 1 : 0);
}

/**
 * Reads the text of a restriction into its parts (pyDEA's read_restriction).
 * `names` are the names of all columns of the data. Throws a DeaError with the
 * reason if it can't be read. Whether the parts can be used is checked by
 * restrictionProblem.
 */
export function readRestriction(text: string, kind: RestrictionKind, names: ReadonlySet<string>): Restriction {
  const sign = ['<=', '>='].find((s) => text.includes(s));
  if (!sign) throw new DeaError('Unexpected constraint type, supported types >= and <=');
  const upper = sign === '<=' ? 0 : 1;
  const sides = text.split(sign).map(pyStrip);
  const cannotParse = () => new DeaError(`Cannot parse constraint: ${text}`);
  if (sides.length !== 2) throw cannotParse();
  const side = categorySide(sides, upper, kind, names);
  const categories = splitCategories(sides[side]!, kind, names);
  if (categories.length > 2 || categories.includes('') || categories.some((c) => c.includes('>=') && !names.has(c))) throw cannotParse();
  return { kind, categories, isLower: side !== upper, bound: parseBound(sides[1 - side]!, text) };
}

/**
 * Why a restriction can't be used, or null if it can (pyDEA's
 * find_restriction_problem). `names` are the names of all columns of the data,
 * `chosen` the inputs and outputs.
 */
export function restrictionProblem(restriction: Restriction, names: ReadonlySet<string>, chosen: ReadonlySet<string>): string | null {
  // a category that is on both sides of a ratio is described once
  const problems = [...new Set(restriction.categories)].flatMap((c) => {
    if (!names.has(c)) return [`There is no column called ${c}.`];
    if (c.includes('/')) return [`${c} can't be used in a weight restriction, because its name contains a /.`];
    return chosen.has(c) ? [] : [`${c} is not chosen as an input or output.`];
  });
  if (problems.length) return problems.join(' ');
  const isRatio = restriction.categories.length === 2;
  if (restriction.kind === 'PRICE_RATIO_RESTRICTIONS') {
    return isRatio ? null : 'This is not a price ratio. Move it to the absolute or virtual restrictions.';
  }
  return isRatio ? 'This is a price ratio. Move it to the price ratio restrictions.' : null;
}

/** Why the text of a restriction can't be read or used, or null if it can (pyDEA's check_restriction). */
export function checkRestriction(text: string, kind: RestrictionKind, names: ReadonlySet<string>, chosen: ReadonlySet<string>): string | null {
  let restriction: Restriction;
  try {
    restriction = readRestriction(text, kind, names);
  } catch (error) {
    if (error instanceof DeaError) return error.message;
    throw error;
  }
  return restrictionProblem(restriction, names, chosen);
}

/** The inputs and outputs, or null until there are both: a run asks for them before it checks the restrictions. */
export function chosenCategories(params: Parameters): Set<string> | null {
  const inputs = parameterList(params.INPUT_CATEGORIES);
  const outputs = parameterList(params.OUTPUT_CATEGORIES);
  return inputs.length && outputs.length ? new Set([...inputs, ...outputs]) : null;
}

/**
 * The message that stops a run (pyDEA's describe_restriction_problems): what
 * to do, then a line for each restriction that can't be used. null if all can
 * be used, or if no input or no output is chosen (chosenCategories).
 */
export function describeRestrictionProblems(params: Parameters, names: ReadonlySet<string>): string | null {
  const chosen = chosenCategories(params);
  if (!chosen) return null;
  const lines = (Object.keys(KIND_NAMES) as RestrictionKind[]).flatMap((kind) =>
    parameterItems(params[kind]).flatMap((text) => {
      const problem = checkRestriction(text, kind, names, chosen);
      return problem === null ? [] : [`${KIND_NAMES[kind]} <${text}>: ${problem}`];
    }),
  );
  if (!lines.length) return null;
  const summary =
    lines.length === 1
      ? "1 weight restriction can't be used. Correct or delete it, then run again."
      : `${lines.length} weight restrictions can't be used. Correct or delete them, then run again.`;
  return [summary, ...lines].join('\n');
}

/**
 * The bounds that restrictions of one kind set (pyDEA's bounds_of): one per
 * category or price ratio, those with a lower bound first, in the order they
 * were first given (pyDEA's dict order; pyDEA iterates the restrictions in set
 * order). Of several lower or several upper bounds on the same one, the
 * strictest is used: the largest lower and the smallest upper bound.
 */
export function boundsOf(restrictions: readonly Restriction[]): Bound[] {
  const bounds = new Map<string, Bound>();
  for (const isLower of [true, false]) {
    for (const { categories, bound } of restrictions.filter((r) => r.isLower === isLower)) {
      const [first, second] = categories as [string, string?];
      const id = JSON.stringify(categories);
      const entry: Bound = bounds.get(id) ?? {
        key: second === undefined ? { kind: 'category', category: first } : { kind: 'ratio', numerator: first, denominator: second },
        lower: null,
        upper: null,
      };
      if (isLower) entry.lower = Math.max(entry.lower ?? bound, bound);
      else entry.upper = Math.min(entry.upper ?? bound, bound);
      bounds.set(id, entry);
    }
  }
  return [...bounds.values()];
}

/** The bounds set by the texts of restrictions of one kind, which must be ones that can be read (checkRestriction). */
export function createBounds(texts: readonly string[], names: ReadonlySet<string>, kind: RestrictionKind = 'ABS_WEIGHT_RESTRICTIONS'): Bound[] {
  return boundsOf(texts.map((text) => readRestriction(text, kind, names)));
}

/** Whether a bound is given (not pyDEA's None). A bound of 0 is one. */
export function isSet(bound: number | null): bound is number {
  return bound !== null;
}
