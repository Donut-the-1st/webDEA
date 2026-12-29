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
 * - a bound on the price ratio A/B, multiplied by a / b (the whole restriction
 *   is then multiplied by a number that keeps its coefficients in the solver's
 *   range, see ratioMultiplier);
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
 * When DMU sizes differ greatly (see sizesDifferGreatly), the values of a
 * small DMU are still small after this. Each DMU is then solved with an LP of
 * its own, with scales close to its own values (see dmuScales).
 *
 * The scales belong to one LP: createLp (models.ts) takes them as an argument,
 * and nothing else keeps them.
 */
import type { DeaContext, ModelSpec } from './models.ts';
import { DeaError, pyRepr } from './params.ts';
import { formatG } from './pyformat.ts';
import { isSet, ratioTextKey } from './restrictions.ts';
import type { Bound } from './restrictions.ts';

/**
 * Each DMU gets its own scales if the largest value of an input or output is
 * more than this many times the smallest one that counts.
 */
export const SIZE_RATIO_LIMIT = 10000;

/**
 * A value counts only if it is more than this many times the largest value of
 * its input or output. HiGHS refuses matrix entries of 1e15 or more, so values
 * further apart than this cannot all be kept.
 */
export const SMALLEST_COUNTED_RATIO = 1e-14;

/**
 * A value of SMALLEST_UNSCALED_VALUE or less counts only if it is more than
 * this many times what the DMU's relative size suggests: one value close to 0
 * in a DMU of ordinary size acts as 0, but the values of a DMU that is small in
 * every column count.
 */
export const SMALLEST_OWN_RATIO = 1e-9;

/**
 * HiGHS takes matrix entries of this or less as 0, also without any scaling. A
 * larger value is never taken as 0 because of the DMU's size: it can look too
 * small only because another DMU has a very large value in that column.
 */
export const SMALLEST_UNSCALED_VALUE = 1e-9;

/**
 * A DMU's own scale is at most this many times the smallest value that counts.
 * HiGHS takes matrix entries of 1e-9 or less as 0, and this keeps that value at
 * about 1e-8 or more after scaling.
 */
export const LARGEST_OWN_SCALE_RATIO = 2 ** 26;

/**
 * A price ratio restriction is used as it is if its converted bound is at most
 * this and at least 1 / this. The larger coefficient of any other is about this.
 */
export const LARGEST_RATIO_COEFFICIENT = 2 ** 20;

/**
 * The smaller coefficient of a price ratio restriction is never below this,
 * because HiGHS takes matrix entries of 1e-9 or less as 0.
 */
export const SMALLEST_RATIO_COEFFICIENT = 2 ** -29;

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

/** The values of one input or output that count, see dataSizes. */
interface ColumnSizes {
  category: string;
  largest: number;
  /** The smallest value that counts. */
  smallest: number;
  /** Absolute values that count, by DMU. */
  counted: Map<number, number>;
}

/** How large the DMUs are, see dataSizes. */
export interface DataSizes {
  /** The inputs and outputs that have a value that counts. */
  columns: ColumnSizes[];
  /** The relative size of each DMU that has one. */
  relative: Map<number, number>;
}

/**
 * The values of the given categories that count when the sizes of DMUs are
 * compared, over all DMUs of the run, as for columnScales. A DMU's relative
 * size is the largest of its values above SMALLEST_COUNTED_RATIO, each divided
 * by the largest value of its category. A value counts if it is above that
 * ratio, and above SMALLEST_OWN_RATIO or SMALLEST_UNSCALED_VALUE. Zeros and
 * dummy values do not count.
 */
export function dataSizes(ctx: DeaContext, categories: readonly string[]): DataSizes {
  const relative = new Map<number, number>();
  const candidates = categories.map((category) => {
    const column = ctx.columns.get(category)!;
    const values: [number, number][] = [];
    ctx.data.values.forEach((row, dmu) => {
      if (!ctx.isMissing(dmu, category)) values.push([dmu, Math.abs(row[column]!)]);
    });
    const largest = values.reduce((a, [, value]) => Math.max(a, value), 0);
    const above = values.filter(([, value]) => value > SMALLEST_COUNTED_RATIO * largest);
    for (const [dmu, value] of above) relative.set(dmu, Math.max(relative.get(dmu) ?? 0, value / largest));
    return { category, largest, above };
  });
  const columns: ColumnSizes[] = [];
  for (const { category, largest, above } of candidates) {
    const counted = new Map(
      above.filter(([dmu, value]) => value / largest > SMALLEST_OWN_RATIO * relative.get(dmu)! || value > SMALLEST_UNSCALED_VALUE),
    );
    if (!counted.size) continue;
    let smallest = Infinity;
    for (const value of counted.values()) smallest = Math.min(smallest, value);
    columns.push({ category, largest, smallest, counted });
  }
  return { columns, relative };
}

/** Whether the largest value of an input or output is more than SIZE_RATIO_LIMIT times the smallest one that counts. */
export function sizesDifferGreatly(sizes: DataSizes): boolean {
  return sizes.columns.some(({ largest, smallest }) => largest / smallest > SIZE_RATIO_LIMIT);
}

/**
 * The scales for the LP of one DMU: for each input and output, the power of 2
 * nearest to the DMU's size in it. That is its own value or, if that is 0,
 * missing or too close to 0, the largest value times the DMU's relative size (1
 * if it has none), so that the scale suits the DMU's other scales.
 * LARGEST_OWN_SCALE_RATIO limits it. A category without any value that counts
 * has the scale 1.
 */
export function dmuScales(sizes: DataSizes, dmu: number): Scales {
  const relative = sizes.relative.get(dmu) ?? 1;
  return new Map(
    sizes.columns.map(({ category, largest, smallest, counted }) => {
      const size = counted.get(dmu) ?? largest * relative;
      return [category, nearestPowerOfTwo(Math.min(size, smallest * LARGEST_OWN_SCALE_RATIO))];
    }),
  );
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

/**
 * The number that a price ratio restriction is multiplied by (pyDEA's
 * get_ratio_multiplier): a power of 2, or 1 for bounds that need no change. A
 * restriction A/B <= bound has the coefficients 1 and bound. If the units of A
 * and B are very different, the converted bound can be so large that HiGHS
 * refuses it, or so small that HiGHS takes it as 0, which would change the
 * restriction. Multiplying both coefficients by the same power of 2 changes
 * nothing else. It is null if one of them would be below
 * SMALLEST_RATIO_COEFFICIENT.
 */
export function ratioMultiplier(bound: number): number | null {
  const size = Math.abs(bound);
  if (size === 0 || (size >= 1 / LARGEST_RATIO_COEFFICIENT && size <= LARGEST_RATIO_COEFFICIENT)) return 1;
  if (!Number.isFinite(size)) return null;
  const multiplier = LARGEST_RATIO_COEFFICIENT / Math.max(1, nearestPowerOfTwo(size));
  return multiplier * Math.min(1, size) < SMALLEST_RATIO_COEFFICIENT ? null : multiplier;
}

/**
 * A price ratio restriction on the weights of scaled data:
 * multiplier * wA >= bound * wB for a lower bound, and <= for an upper bound.
 */
export interface RatioRestriction {
  numerator: string;
  denominator: string;
  isLower: boolean;
  multiplier: number;
  /** The converted bound, times the multiplier. */
  bound: number;
  /** The position of its bound in priceRatioBounds. */
  position: number;
}

/**
 * The price ratio restrictions of a specification in the user's units,
 * converted for scaled data (pyDEA's get_ratio_coefficients), in the order in
 * which the models add them. Throws pyDEA's message if a bound is
 * far too large or far too small for the values of A and B.
 */
export function ratioRestrictions(spec: ModelSpec, scales: Scales): RatioRestriction[] {
  const scaled = scaleSpec(spec, scales).priceRatioBounds;
  return spec.priceRatioBounds.flatMap((original, position) => {
    const { key } = original;
    if (key.kind !== 'ratio') throw new DeaError(pyRepr(key.category));
    const { numerator, denominator } = key;
    return (['lower', 'upper'] as const).flatMap((side) => {
      const old = original[side];
      const bound = scaled[position]![side];
      if (!isSet(old) || !isSet(bound)) return [];
      const isLower = side === 'lower';
      const multiplier = ratioMultiplier(bound);
      // a bound can also become 0 only because it is so small
      if (multiplier === null || (bound === 0 && old !== 0)) {
        const text =
          spec.priceRatioTexts?.get(ratioTextKey(numerator, denominator, isLower, old)) ??
          `${numerator}/${denominator} ${isLower ? '>=' : '<='} ${formatG(old)}`;
        throw new DeaError(
          `Price ratio restriction <${text}> can't be used, because its bound is far too large or far too small for the values of ${numerator} and ${denominator}. ` +
            'Check that the bound is in the units of the data, then correct it or remove the restriction.',
        );
      }
      return [{ numerator, denominator, isLower, multiplier, bound: multiplier * bound, position }];
    });
  });
}

/** A bound times a factor. A bound that is not set or is 0 stays as it is. */
function times(bound: number | null, factor: number): number | null {
  return bound ? bound * factor : bound;
}

/** A category's weight for scaled data, converted to the user's units. */
export function weightInUserUnits(scales: Scales, category: string, weight: number): number {
  return weight / scaleOf(scales, category);
}
