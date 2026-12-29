/**
 * Weight restriction parsing: a port of pyDEA's dea_utils.create_bounds,
 * parse_constraint and parse_price_ratio.
 *
 * Accepted forms: `Cat <= v`, `Cat >= v`, `v <= Cat`, `v >= Cat`, and the
 * same with `A/B` (price ratio) in place of `Cat`.
 */
import { DeaError, pyFloat, pyStrip } from './params.ts';

export type BoundKey = { kind: 'category'; category: string } | { kind: 'ratio'; numerator: string; denominator: string };

export interface Bound {
  key: BoundKey;
  /** null when not given (pyDEA's None). */
  lower: number | null;
  upper: number | null;
}

const keyString = (key: BoundKey) =>
  key.kind === 'category' ? `c\u0000${key.category}` : `r\u0000${key.numerator}\u0000${key.denominator}`;

/** Lower or upper bounds by category or price ratio. */
class BoundMap {
  readonly map = new Map<string, { key: BoundKey; value: number }>();
  private readonly stricter: (a: number, b: number) => number;
  /** `stricter` is Math.max for lower bounds and Math.min for upper bounds. */
  constructor(stricter: (a: number, b: number) => number) {
    this.stricter = stricter;
  }
  /** pyDEA's dea_utils.add_bound: of two bounds with the same key, the stricter is kept. */
  add(key: BoundKey, value: number) {
    this.map.set(keyString(key), { key, value: this.stricter(this.get(key) ?? value, value) });
  }
  get(key: BoundKey): number | null {
    return this.map.get(keyString(key))?.value ?? null;
  }
}

/** pyDEA's MAX_RESTRICTION_BOUND: HiGHS treats 1e20 or more as infinite. */
export const MAX_RESTRICTION_BOUND = 1e20;

/** pyDEA's dea_utils.parse_restriction_bound. */
function finiteBound(text: string, constraint: string): number {
  let value: number;
  try {
    value = pyFloat(text);
  } catch (error) {
    if (!(error instanceof DeaError)) throw error;
    throw new DeaError(`Weight restriction <${constraint}> needs a number as its bound, not <${pyStrip(text)}>`);
  }
  if (!Number.isFinite(value)) throw new DeaError(`Weight restriction <${constraint}> needs a finite number as its bound`);
  if (Math.abs(value) >= MAX_RESTRICTION_BOUND) {
    throw new DeaError(`The bound of weight restriction <${constraint}> is too large for the solver: it must be less than 1e+20`);
  }
  return value;
}

function parsePriceRatio(element: string, value: string, constraint: string, categories: ReadonlySet<string>, bounds: BoundMap): void {
  const parts = element.split('/');
  if (parts.length !== 2) throw new DeaError(`Cannot parse constraint: ${constraint}`);
  const numerator = parts[0]!.trim();
  const denominator = parts[1]!.trim();
  if (!categories.has(numerator) || !categories.has(denominator)) {
    throw new DeaError(`Incorrect constraint, category does not exist: ${constraint}`);
  }
  bounds.add({ kind: 'ratio', numerator, denominator }, finiteBound(value, constraint));
}

function parseConstraint(constraint: string, split: '<=' | '>=', lower: BoundMap, upper: BoundMap, categories: ReadonlySet<string>): boolean {
  let first: 0 | 1;
  if (constraint.includes('<=')) first = 0;
  else if (constraint.includes('>=')) first = 1;
  else throw new DeaError('Unexpected constraint type, supported types >= and <=');
  if (!constraint.includes(split)) return false;
  const elements = constraint.split(split).map((e) => e.trim());
  if (elements.length !== 2) throw new DeaError(`Cannot parse constraint: ${constraint}`);
  const a = elements[first]!;
  const b = elements[1 - first]!;
  if (a.includes('/')) parsePriceRatio(a, b, constraint, categories, upper);
  else if (b.includes('/')) parsePriceRatio(b, a, constraint, categories, lower);
  else if (categories.has(a)) upper.add({ kind: 'category', category: a }, finiteBound(b, constraint));
  else if (categories.has(b)) lower.add({ kind: 'category', category: b }, finiteBound(a, constraint));
  else throw new DeaError(`Incorrect constraint, category does not exist: ${constraint}`);
  return true;
}

/**
 * pyDEA's create_bounds: parses the constraints and returns one bound per
 * category or category pair, lower bounds' keys first, in the order they
 * were first given (pyDEA's dict order; pyDEA iterates the constraints in
 * set order). Of several lower or several upper bounds on the same key, the
 * strictest is used: the largest lower and the smallest upper bound.
 */
export function createBounds(constraints: readonly string[], categories: ReadonlySet<string>): Bound[] {
  const lower = new BoundMap(Math.max);
  const upper = new BoundMap(Math.min);
  for (const constraint of constraints) {
    const le = parseConstraint(constraint, '<=', lower, upper, categories);
    const ge = parseConstraint(constraint, '>=', lower, upper, categories);
    if (!(le || ge)) throw new DeaError(`Cannot parse constraint: ${constraint}`);
  }
  const result = new Map<string, Bound>();
  for (const [k, { key, value }] of lower.map) result.set(k, { key, lower: value, upper: upper.get(key) });
  for (const [k, { key, value }] of upper.map) {
    const existing = result.get(k);
    if (existing) existing.upper = value;
    else result.set(k, { key, lower: lower.get(key), upper: value });
  }
  return [...result.values()];
}

/** Whether a bound is given (not pyDEA's None). A bound of 0 is one. */
export function isSet(bound: number | null): bound is number {
  return bound !== null;
}
