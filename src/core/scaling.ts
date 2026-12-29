/**
 * The scales that the models divide inputs and outputs by, a port of pyDEA's
 * data_processing/data_scales.py. HiGHS works with absolute tolerances (it
 * takes a matrix entry of 1e-9 or less as 0, for example), so data in extreme
 * units would give wrong scores.
 *
 * The models see each value divided by the scale of its category (see
 * modelValues). The scale is a power of 2 close to the largest value, so
 * dividing by it does not round. If category A is divided by a, and B by b,
 * the models use:
 *
 * - an absolute bound on the weight of A, multiplied by a;
 * - a virtual bound as it is;
 * - a bound on the price ratio A/B, multiplied by a / b;
 * - the multiplier tolerance of A's weight, multiplied by a;
 * - the slack of A in the second phase of two phase counted a times (all then
 *   divided by the same number), so that the sum of slacks in the user's units
 *   is still what is maximised. Where scales are more than about a million
 *   times apart, slacks in the smallest ones count more, because the solver
 *   could miss them otherwise.
 *
 * A weight of A in a solved model is divided by a before it is stored in the
 * solution. Scores, lambdas and targets need no conversion. So everything
 * outside the models is in the user's units.
 *
 * The scales belong to one LP: createLp (models.ts) takes them as an argument,
 * and nothing else keeps them.
 */
import type { DeaContext, ModelSpec } from './models.ts';
import type { Bound } from './restrictions.ts';

/** The scale of each input and output. */
export type Scales = ReadonlyMap<string, number>;

/**
 * The power of 2 nearest to a value of 0 or more, by ratio: 2 ** -1022 to
 * 2 ** 1023, and 1 for 0 and for a value that is not finite. It is made from
 * the bits of the number, because a logarithm could be rounded to the wrong
 * side.
 */
export function nearestPowerOfTwo(largest: number): number {
  if (largest === 0 || !Number.isFinite(largest)) return 1;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, largest);
  const high = view.getUint32(0);
  // the number is mantissa * 2 ** (exponent - 1022), with 0.5 <= mantissa < 1.
  // The exponent is 0 for numbers below 2 ** -1022, which have the smallest scale
  const exponent = (high >>> 20) & 0x7ff;
  view.setUint32(0, (high & 0xfffff) | (1022 << 20));
  const mantissa = view.getFloat64(0);
  const nearest = mantissa < Math.sqrt(0.5) ? exponent : exponent + 1;
  view.setUint32(0, Math.min(Math.max(nearest, 1), 2046) << 20);
  view.setUint32(4, 0);
  return view.getFloat64(0);
}

/**
 * The scale of each of the given categories: the power of 2 nearest to its
 * largest absolute value over all DMUs of the run, also those that are out of
 * play in a model (super efficiency, peel the onion, categorical DMUs). Dummy
 * values of missing data do not count.
 */
export function columnScales(ctx: DeaContext, categories: readonly string[]): Scales {
  const scales = new Map<string, number>();
  for (const category of categories) {
    const column = ctx.columns.get(category)!;
    let largest = 0;
    ctx.data.values.forEach((row, dmu) => {
      const size = Math.abs(row[column]!);
      if (size > largest && !ctx.isMissing(dmu, category)) largest = size;
    });
    scales.set(category, nearestPowerOfTwo(largest));
  }
  return scales;
}

/** The scale of a category, 1 if it has none. */
export function scaleOf(scales: Scales, category: string): number {
  return scales.get(category) ?? 1;
}

/** The data as an LP uses it: each value divided by the scale of its category. */
export interface ModelValues {
  /** pyDEA's InputData.model_value. */
  value(dmu: number, category: string): number;
  /**
   * pyDEA's InputData.own_value: the value a model puts in for the DMU that is
   * being scored. It is 0 if it is missing, so that the category does not
   * count for this DMU (see missing-inputs.ts).
   */
  ownValue(dmu: number, category: string): number;
  /** -ownValue, with 0 and not -0 for a missing value, as in pyDEA. */
  minusOwnValue(dmu: number, category: string): number;
}

export function modelValues(ctx: DeaContext, scales: Scales): ModelValues {
  const value = (dmu: number, category: string) => ctx.data.values[dmu]![ctx.columns.get(category)!]! / scaleOf(scales, category);
  return {
    value,
    ownValue: (dmu, category) => (ctx.isMissing(dmu, category) ? 0 : value(dmu, category)),
    minusOwnValue: (dmu, category) => (ctx.isMissing(dmu, category) ? 0 : -value(dmu, category)),
  };
}

/**
 * The specification with its absolute and price ratio bounds converted to
 * bounds on the weights of scaled data (pyDEA's scaled_bounds). Virtual bounds
 * do not change. The multiplier tolerance is a number for each category, so
 * the multiplier LP converts it.
 */
export function scaleSpec(spec: ModelSpec, scales: Scales): ModelSpec {
  const scaled = (bound: Bound): Bound => {
    const { key } = bound;
    const factor = key.kind === 'ratio' ? scaleOf(scales, key.numerator) / scaleOf(scales, key.denominator) : scaleOf(scales, key.category);
    return { key, lower: times(bound.lower, factor), upper: times(bound.upper, factor) };
  };
  return { ...spec, absBounds: spec.absBounds.map(scaled), priceRatioBounds: spec.priceRatioBounds.map(scaled) };
}

/** A bound times a factor. A bound that is not set or is 0 stays as it is. */
function times(bound: number | null, factor: number): number | null {
  return bound ? bound * factor : bound;
}

/** A category's weight for scaled data, converted to the user's units. */
export function weightInUserUnits(scales: Scales, category: string, weight: number): number {
  return weight / scaleOf(scales, category);
}
