/**
 * The rules for weight restrictions: how the text of one is read into its
 * parts, whether these can be used with the chosen inputs and outputs, and how
 * its categories are renamed. A port of pyDEA's weight_restrictions.py, and of
 * the renaming in its parameters.py. The models use only the bounds that the
 * parts give.
 *
 * Accepted forms: `Cat <= v`, `Cat >= v`, `v <= Cat`, `v >= Cat`, and the
 * same with `A/B` (price ratio) in place of `Cat`.
 */
import { CATEGORY_AND_DATA_PARAMETERS, DeaError, isPyFloat, parameterItems, parameterList, pyFloat, pyStrip } from './params.ts';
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
 * find_category_side); the other side is its bound. This is the side that
 * names columns of the data. If both do, it is the one whose other side is a
 * number, because a column can be called like the bound. For the same reason, a
 * number that names a column is the bound if the other side is neither a number
 * nor a column. If no side names columns, it is the side that is not a number.
 * The left side is used if that does not decide it. `upper`, the side that is
 * less than the other, is used if both sides name columns and both or none are
 * numbers.
 */
function categorySide(sides: readonly string[], upper: number, kind: RestrictionKind, names: ReadonlySet<string>): number {
  const naming = [upper, 1 - upper].filter((i) => splitCategories(sides[i]!, kind, names).every((c) => names.has(c)));
  const side = naming.find((i) => isPyFloat(sides[1 - i]!));
  if (side !== undefined) return side;
  if (naming.length === 1 && isPyFloat(sides[naming[0]!]!)) return 1 - naming[0]!;
  return naming[0] ?? (isPyFloat(sides[0]!) && !isPyFloat(sides[1]!) ? 1 : 0);
}

/** The texts on both sides of the sign of a restriction, and which of them is less than the other; null without a sign. */
function splitSides(text: string): { sides: string[]; upper: number } | null {
  const sign = ['<=', '>='].find((s) => text.includes(s));
  return sign === undefined ? null : { sides: text.split(sign), upper: sign === '<=' ? 0 : 1 };
}

/**
 * Reads the text of a restriction into its parts (pyDEA's read_restriction).
 * `names` are the names of all columns of the data. Throws a DeaError with the
 * reason if it can't be read. Whether the parts can be used is checked by
 * restrictionProblem.
 */
export function readRestriction(text: string, kind: RestrictionKind, names: ReadonlySet<string>): Restriction {
  const split = splitSides(text);
  if (!split) throw new DeaError('Unexpected constraint type, supported types >= and <=');
  const { upper } = split;
  const sides = split.sides.map(pyStrip);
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

/** The restrictions that can't be used, by kind and in the order written, each with the reason (pyDEA's find_problems). */
function unusableRestrictions(params: Parameters, names: ReadonlySet<string>, chosen: ReadonlySet<string>): { kind: RestrictionKind; text: string; problem: string }[] {
  return (Object.keys(KIND_NAMES) as RestrictionKind[]).flatMap((kind) =>
    parameterItems(params[kind]).flatMap((text) => {
      const problem = checkRestriction(text, kind, names, chosen);
      return problem === null ? [] : [{ kind, text, problem }];
    }),
  );
}

/**
 * A message for each restriction that can't be used, for when parameters are
 * loaded or saved (pyDEA's describe_problems). Until there are an input and an
 * output, none is named because its column is not chosen.
 */
export function describeUnusableRestrictions(params: Parameters, names: ReadonlySet<string>): string[] {
  return unusableRestrictions(params, names, chosenCategories(params) ?? names).map(
    // not all reasons end with a full stop
    ({ text, problem }) => `The weight restriction <${text}> can't be used: ${problem.replace(/\.$/, '')}. Run stops until it is corrected or deleted.`,
  );
}

/**
 * The message that stops a run (pyDEA's describe_restriction_problems): what
 * to do, then a line for each restriction that can't be used. null if all can
 * be used, or if no input or no output is chosen (chosenCategories).
 */
export function describeRestrictionProblems(params: Parameters, names: ReadonlySet<string>): string | null {
  const chosen = chosenCategories(params);
  if (!chosen) return null;
  const lines = unusableRestrictions(params, names, chosen).map(({ kind, text, problem }) => `${KIND_NAMES[kind]} <${text}>: ${problem}`);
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
 * order). Of several lower or several upper bounds on the same one, only one is
 * returned: the largest lower and the smallest upper bound. This is the
 * strictest, except on some price ratios, see furtherRatioBounds.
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

/**
 * The bounds on price ratios that must be used as well as those of boundsOf
 * (pyDEA's further_ratio_bounds), in the order of the restrictions. The models
 * use a bound b on A/B as a bound b * wB on the weight wA. Only the weight of a
 * weakly disposable category can be negative, and if wB is, a larger upper
 * bound or a smaller lower bound is the stricter one. So if B is weakly
 * disposable, every different bound is used.
 */
export function furtherRatioBounds(restrictions: readonly Restriction[], weaklyDisposable: ReadonlySet<string>): Bound[] {
  // the bounds used so far, by ratio and direction
  const used = new Map<string, number[]>();
  const usedOf = (numerator: string, denominator: string, isLower: boolean) => {
    const id = JSON.stringify([numerator, denominator, isLower]);
    if (!used.has(id)) used.set(id, []);
    return used.get(id)!;
  };
  for (const { key, lower, upper } of boundsOf(restrictions)) {
    if (key.kind !== 'ratio') continue;
    if (isSet(lower)) usedOf(key.numerator, key.denominator, true).push(lower);
    if (isSet(upper)) usedOf(key.numerator, key.denominator, false).push(upper);
  }
  return restrictions.flatMap(({ categories, isLower, bound }) => {
    const [numerator, denominator] = categories as [string, string];
    if (!weaklyDisposable.has(denominator)) return [];
    const others = usedOf(numerator, denominator, isLower);
    if (others.includes(bound)) return [];
    others.push(bound);
    return [{ key: { kind: 'ratio', numerator, denominator }, lower: isLower ? bound : null, upper: isLower ? null : bound }];
  });
}

/** The bounds set by the texts of restrictions of one kind, which must be ones that can be read (checkRestriction). */
export function createBounds(texts: readonly string[], names: ReadonlySet<string>, kind: RestrictionKind = 'ABS_WEIGHT_RESTRICTIONS'): Bound[] {
  return boundsOf(texts.map((text) => readRestriction(text, kind, names)));
}

/** All bounds that the models use for the texts of price ratio restrictions: those of boundsOf, then those of furtherRatioBounds. */
export function createRatioBounds(texts: readonly string[], names: ReadonlySet<string>, weaklyDisposable: ReadonlySet<string>): Bound[] {
  const restrictions = texts.map((text) => readRestriction(text, 'PRICE_RATIO_RESTRICTIONS', names));
  return [...boundsOf(restrictions), ...furtherRatioBounds(restrictions, weaklyDisposable)];
}

/** The key of a price ratio restriction in what createRatioTexts returns. */
export function ratioTextKey(numerator: string, denominator: string, isLower: boolean, bound: number): string {
  return JSON.stringify([numerator, denominator, isLower, bound]);
}

/**
 * The price ratio restrictions as the user wrote them, for messages (pyDEA's
 * get_ratio_texts), by ratioTextKey. The first one, if several say the same.
 */
export function createRatioTexts(texts: readonly string[], names: ReadonlySet<string>): Map<string, string> {
  const byKey = new Map<string, string>();
  for (const text of texts) {
    const { categories, isLower, bound } = readRestriction(text, 'PRICE_RATIO_RESTRICTIONS', names);
    const [numerator, denominator] = categories as [string, string];
    const key = ratioTextKey(numerator, denominator, isLower, bound);
    if (!byKey.has(key)) byKey.set(key, text);
  }
  return byKey;
}

/** Whether a bound is given (not pyDEA's None). A bound of 0 is one. */
export function isSet(bound: number | null): bound is number {
  return bound !== null;
}

/**
 * The category or price ratio of a restriction (pyDEA's
 * find_category_name_in_restrictions), on the side that readRestriction takes,
 * with its position; null if the text can't be split into two sides.
 */
function restrictedPart(text: string, kind: RestrictionKind, names: ReadonlySet<string>): { name: string; start: number } | null {
  const split = splitSides(text);
  if (split?.sides.length !== 2) return null;
  const { sides, upper } = split;
  const side = categorySide(sides.map(pyStrip), upper, kind, names);
  const name = pyStrip(sides[side]!);
  // the sign has two characters
  return name === '' ? null : { name, start: (side === 1 ? sides[0]!.length + 2 : 0) + sides[side]!.indexOf(name) };
}

/** The two categories of a price ratio, or null if there are not two. */
function ratioCategories(ratio: string): [string, string] | null {
  const parts = ratio.split('/').map(pyStrip);
  return parts.length === 2 ? (parts as [string, string]) : null;
}

/**
 * The categories that a restriction names: both of a price ratio, and none if
 * it can't be split into its parts. `names` are the names of all columns of
 * the data.
 */
export function restrictionCategories(kind: RestrictionKind, text: string, names: ReadonlySet<string>): string[] {
  const found = restrictedPart(text, kind, names);
  if (!found) return [];
  return kind === 'PRICE_RATIO_RESTRICTIONS' ? (ratioCategories(found.name) ?? []) : [found.name];
}

/**
 * A restriction with its categories renamed (pyDEA's renamed_value). The rest
 * of its text stays, except for spaces around the `/` of a renamed price
 * ratio. One that can't be split into its parts is returned as it is. `names`
 * are the names of all columns before the change.
 */
export function renameRestriction(text: string, kind: RestrictionKind, newNames: ReadonlyMap<string, string>, names: ReadonlySet<string>): string {
  const found = restrictedPart(text, kind, names);
  if (!found) return text;
  // only the two categories: a third one can be called like the ratio
  const categories = kind === 'PRICE_RATIO_RESTRICTIONS' ? ratioCategories(found.name) : [found.name];
  if (!categories?.some((c) => newNames.has(c))) return text;
  return text.slice(0, found.start) + categories.map((c) => newNames.get(c) ?? c).join('/') + text.slice(found.start + found.name.length);
}

/** Renames, given as [old name, new name], by old name. */
export function newNamesOf(renames: readonly (readonly [string, string])[]): Map<string, string> {
  const newNames = new Map<string, string>();
  for (const [old, name] of renames) if (old !== name && !newNames.has(old)) newNames.set(old, name);
  return newNames;
}

/** Renames one category, see renameCategories. */
export function renameCategory(params: Parameters, oldName: string, newName: string): Parameters {
  return renameCategories(params, [[oldName, newName]]);
}

/**
 * pyDEA's Parameters.change_category_names: renames categories, given as
 * [old name, new name], all at once, so that they can also swap names, in every
 * parameter that names categories, also inside weight restrictions and in
 * either part of a price ratio. A parameter that changes is written back joined
 * by '; ', in its order. `names` are the names of all columns before the
 * change, besides the old ones in `renames`: they tell a category called by a
 * number from the bound of its restriction.
 */
export function renameCategories(params: Parameters, renames: readonly (readonly [string, string])[], names: readonly string[] = []): Parameters {
  const result = { ...params };
  const newNames = newNamesOf(renames);
  const known = new Set([...names, ...newNames.keys()]);
  for (const name of CATEGORY_AND_DATA_PARAMETERS) {
    if (name === 'DATA_FILE' || name === 'OUTPUT_FILE') continue;
    if (name === 'CATEGORICAL_CATEGORY') {
      result[name] = newNames.get(params[name]) ?? params[name];
      continue;
    }
    const isRestrictions = name === 'ABS_WEIGHT_RESTRICTIONS' || name === 'VIRTUAL_WEIGHT_RESTRICTIONS' || name === 'PRICE_RATIO_RESTRICTIONS';
    const items = isRestrictions ? parameterItems(params[name]) : parameterList(params[name]);
    const renamed = items.map((item) => (isRestrictions ? renameRestriction(item, name, newNames, known) : (newNames.get(item) ?? item)));
    if (renamed.some((item, i) => item !== items[i])) result[name] = renamed.join('; ');
  }
  return result;
}
