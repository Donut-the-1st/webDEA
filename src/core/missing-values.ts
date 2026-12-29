/**
 * What a run does with missing values (parameter MISSING_VALUES), as pyDEA's
 * read_data.leave_out_missing_values, read_data.code_missing_values and
 * run_routine._handle_missing_values do it: leave out the DMUs that have no
 * value for a category the model uses, or replace the missing values by
 * dummy values, which the models leave out (missing-inputs.ts).
 */
import type { DeaData, SourceData } from './data.ts';
import { DeaError, parameterList, parseMissingValues } from './params.ts';
import type { Parameters } from './params.ts';

/** A DMU left out of the run, with the categories it has no value for. */
export interface LeftOutDmu {
  name: string;
  /** The DMU's index in the data given to the run. */
  index: number;
  categories: string[];
}

/** The data the models use, and what was done to get it. */
export interface PreparedData {
  /** The complete data: DMUs and columns left out, missing values coded by dummy values. */
  data: DeaData;
  /** Index in the source data of each DMU of `data`. */
  keptDmus: number[];
  leftOut: LeftOutDmu[];
  /** pyDEA's warnings, in its order. */
  warnings: string[];
}

/** A row can be shorter than the header; its last values are missing. */
const valueOf = (row: readonly (number | null)[], column: number): number | null => row[column] ?? null;

/** The data with the given DMUs and columns, which must be complete. */
function select(source: SourceData, dmus: readonly number[], columns: readonly number[]): DeaData {
  return {
    dmus: dmus.map((d) => source.dmus[d]!),
    categories: columns.map((c) => source.categories[c]!),
    values: dmus.map((d) => {
      const row = columns.map((c) => valueOf(source.values[d]!, c)!);
      // a row longer than the header keeps its length, for validateData
      return source.values[d]!.length > source.categories.length ? [...row, ...(source.values[d]!.slice(source.categories.length) as number[])] : row;
    }),
  };
}

/**
 * pyDEA's leave_out_missing_values: leaves out the DMUs with a missing value
 * in a category the model uses, and the other categories that have a missing
 * value.
 */
export function leaveOutMissingValues(source: SourceData, used: ReadonlySet<string>): Omit<PreparedData, 'warnings'> {
  const columns = source.categories
    .map((_, c) => c)
    .filter((c) => used.has(source.categories[c]!) || source.values.every((row) => valueOf(row, c) !== null));
  const keptDmus: number[] = [];
  const leftOut: LeftOutDmu[] = [];
  source.dmus.forEach((name, index) => {
    const categories = columns.filter((c) => valueOf(source.values[index]!, c) === null).map((c) => source.categories[c]!);
    if (categories.length) leftOut.push({ name, index, categories });
    else keptDmus.push(index);
  });
  return { data: select(source, keptDmus, columns), keptDmus, leftOut };
}

export interface CodedCategories {
  inputs: ReadonlySet<string>;
  outputs: ReadonlySet<string>;
  /** Used categories that cannot have a missing value: the categorical category and weakly disposable ones. */
  excluded: ReadonlySet<string>;
  nonDiscretionary: ReadonlySet<string>;
}

/**
 * pyDEA's has_gap_and_only_zeros: the DMU has no value for an input, and 0 for
 * every discretionary input that it has a value for, or the same for the
 * outputs. Nothing is then left to scale, although the DMU may have more than
 * 0 of what it lacks. A DMU without a value for any discretionary category of
 * the side is not meant here (see codeMissingValues).
 */
function hasGapAndOnlyZeros(
  categories: readonly string[],
  row: readonly (number | null)[],
  side: ReadonlySet<string>,
  nonDiscretionary: ReadonlySet<string>,
): boolean {
  const columns = categories.map((_, k) => k).filter((k) => side.has(categories[k]!));
  const known = columns.filter((k) => !nonDiscretionary.has(categories[k]!) && valueOf(row, k) !== null);
  return columns.some((k) => valueOf(row, k) === null) && known.length > 0 && known.every((k) => row[k] === 0);
}

/**
 * pyDEA's code_missing_values (Kuosmanen, "Data envelopment analysis with
 * missing data", JORS 60, 2009): a missing output becomes 0 and a missing
 * input the largest value of that input. The models do not use the number
 * for an input: they leave the input out for the DMU that lacks it (see
 * missing-inputs.ts). `data.missing` marks the coded values.
 *
 * A DMU with no value for any of the discretionary inputs, or for any of the
 * discretionary outputs, cannot be evaluated and is left out. Where every
 * input (or output) is non-discretionary, any value of them is enough. A DMU
 * that lacks an input and has 0 for the other discretionary inputs, or the same
 * for the outputs, is left out for the same reason (hasGapAndOnlyZeros).
 */
export function codeMissingValues(source: SourceData, { inputs, outputs, excluded, nonDiscretionary }: CodedCategories): Omit<PreparedData, 'warnings'> {
  const { categories, values } = source;
  const used = (c: string) => inputs.has(c) || outputs.has(c) || excluded.has(c);
  // the categories of each side of which a DMU must have at least one value
  const sides = [inputs, outputs].map((side) => {
    const usedSide = categories.filter((c) => side.has(c));
    const discretionary = usedSide.filter((c) => !nonDiscretionary.has(c));
    return discretionary.length ? discretionary : usedSide;
  });
  const keptDmus: number[] = [];
  const leftOut: LeftOutDmu[] = [];
  source.dmus.forEach((name, index) => {
    const noValue = categories.filter((c, k) => used(c) && valueOf(values[index]!, k) === null);
    const nothingToScale =
      [inputs, outputs].some((side) => hasGapAndOnlyZeros(categories, values[index]!, side, nonDiscretionary)) ||
      sides.some((side) => side.length && side.every((c) => noValue.includes(c)));
    if (nothingToScale) leftOut.push({ name, index, categories: noValue });
    else keptDmus.push(index);
  });
  if (leftOut.length && !keptDmus.length) return { data: { dmus: [], categories: [...categories], values: [] }, keptDmus, leftOut };

  const columns: number[] = [];
  const dummies = new Map<number, number>();
  categories.forEach((category, k) => {
    const column = keptDmus.map((d) => valueOf(values[d]!, k));
    const firstMissing = column.indexOf(null);
    if (!used(category)) {
      if (firstMissing < 0) columns.push(k);
      return;
    }
    if (column.every((v) => v === null)) {
      throw new DeaError(`Category <${category}> has no values${leftOut.length ? ' in the DMUs that can be evaluated' : ''}`);
    }
    if (firstMissing >= 0 && excluded.has(category)) {
      throw new DeaError(
        `DMU <${source.dmus[keptDmus[firstMissing]!]}> has no value for category <${category}>. Dummy values for missing data cannot be used for this category`,
      );
    }
    columns.push(k);
    // a placeholder of a sensible size; every observed value can be 0
    const largest = inputs.has(category) ? column.reduce<number>((a, v) => (v === null ? a : Math.max(a, Math.abs(v))), 0) || 1 : 0;
    dummies.set(k, largest);
  });
  const missing: [number, string][] = [];
  const data = select(source, keptDmus, columns);
  data.values.forEach((row, d) => {
    columns.forEach((k, c) => {
      if (row[c] !== null) return;
      missing.push([d, categories[k]!]);
      row[c] = dummies.get(k)!;
    });
  });
  return { data: missing.length ? { ...data, missing } : data, keptDmus, leftOut };
}

/** pyDEA's describe_left_out_dmus and describe_missing_values: "B (no value for I1); C (no value for O1, O2)". */
function describe(dmus: Iterable<{ name: string; categories: readonly string[] }>): string {
  return [...dmus].map((d) => `${d.name} (no value for ${d.categories.join(', ')})`).join('; ');
}

/** The missing values of the data by DMU, in the order of the data. */
export function missingByDmu(data: DeaData): { dmu: number; name: string; categories: string[] }[] {
  const byDmu = new Map<number, string[]>();
  for (const [d, category] of data.missing ?? []) {
    const list = byDmu.get(d);
    if (list) list.push(category);
    else byDmu.set(d, [category]);
  }
  return [...byDmu].map(([dmu, categories]) => ({ dmu, name: data.dmus[dmu]!, categories }));
}

/** pyDEA's _handle_missing_values: applies parameter MISSING_VALUES to the data of a run. */
export function prepareData(source: SourceData, params: Parameters): PreparedData {
  const mode = parseMissingValues(params.MISSING_VALUES);
  const inputs = new Set(parameterList(params.INPUT_CATEGORIES));
  const outputs = new Set(parameterList(params.OUTPUT_CATEGORIES));
  // one name, which the models use as it is, also with ";" in it
  const categorical = params.CATEGORICAL_CATEGORY;
  const nonDiscretionary = new Set(parameterList(params.NON_DISCRETIONARY_CATEGORIES));
  const dummy = mode === 'dummy values';
  const prepared = dummy
    ? codeMissingValues(source, {
        inputs,
        outputs,
        excluded: new Set([categorical, ...parameterList(params.WEAKLY_DISPOSAL_CATEGORIES)]),
        nonDiscretionary,
      })
    : leaveOutMissingValues(source, new Set([...inputs, ...outputs, categorical]));
  const warnings: string[] = [];
  const { data, leftOut } = prepared;
  if (leftOut.length) {
    if (!data.dmus.length) throw new DeaError(`Every DMU has a missing value for a category the model uses: ${describe(leftOut)}`);
    const kind = nonDiscretionary.size ? 'discretionary ' : '';
    const reason = dummy ? `no value for any ${kind}input or for any ${kind}output` : 'missing values';
    // the side on which a DMU has a gap and only zeros
    const onlyZeros = (d: LeftOutDmu): 'input' | 'output' | null => {
      const has = (side: ReadonlySet<string>) => dummy && hasGapAndOnlyZeros(source.categories, source.values[d.index]!, side, nonDiscretionary);
      return has(inputs) ? 'input' : has(outputs) ? 'output' : null;
    };
    const warn = (because: string, dmus: LeftOutDmu[]) => {
      if (dmus.length) warnings.push(`${dmus.length} DMU(s) left out because ${because}: ${describe(dmus)}`);
    };
    warn(`of ${reason}`, leftOut.filter((d) => onlyZeros(d) === null));
    for (const side of ['input', 'output'] as const) {
      warn(`an ${side} has no value and every other ${kind}${side} is 0`, leftOut.filter((d) => onlyZeros(d) === side));
    }
  }
  if (data.missing?.length) {
    warnings.push(
      `${data.missing.length} missing value(s) replaced by dummy values, which the models leave out (Kuosmanen 2009): ${describe(missingByDmu(data))}`,
    );
  }
  return { ...prepared, warnings };
}
