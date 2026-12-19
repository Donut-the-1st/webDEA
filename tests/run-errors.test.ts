/**
 * Errors pyDEA reports that no reference case covers. pyDEA's messages were
 * checked by running its CLI (3fee3af) on the same data and parameters;
 * where webDEA's message is clearer, docs/differences.md lists it.
 */
import { beforeAll, expect, test } from 'vitest';
import { DeaError, makeParameters, runDea } from '../src/core/index.ts';
import type { DeaData } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
});

const data: DeaData = {
  dmus: ['A', 'B', 'C'],
  categories: ['I1', 'O1'],
  values: [
    [2, 3],
    [1, 0],
    [3, 5],
  ],
};

function errorOf(parameters: Record<string, string>, values: number[][] = data.values): unknown {
  try {
    runDea(highs, { ...data, values }, makeParameters({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', ...parameters }));
  } catch (error) {
    return error;
  }
  return undefined;
}

test('a virtual weight restriction on a category with a zero value stops an envelopment run', () => {
  const error = errorOf({ DEA_FORM: 'env', VIRTUAL_WEIGHT_RESTRICTIONS: 'O1 >= 0.1' });
  expect(error).toBeInstanceOf(DeaError);
  // pyDEA: "float division by zero"
  expect((error as Error).message).toBe(
    'Virtual weight restriction on category <O1> cannot be used with the envelopment form: DMU <B> has the value 0 in this category',
  );
});

test('the multiplier form needs a tolerance', () => {
  const error = errorOf({ DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: '' });
  expect(error).toBeInstanceOf(DeaError);
  // pyDEA: "could not convert string to float: ''"
  expect((error as Error).message).toBe('Parameter <MULTIPLIER_MODEL_TOLERANCE> must be set for the multiplier form, for example to 0');
});

test('the multiplier tolerance must be a number', () => {
  const error = errorOf({ DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: ' abc ' });
  expect(error).toBeInstanceOf(DeaError);
  // pyDEA: "could not convert string to float: ' abc '"
  expect((error as Error).message).toBe('Parameter <MULTIPLIER_MODEL_TOLERANCE> must be a number, not <abc>');
});

function messageOf(parameters: Record<string, string>, values?: number[][]): string {
  const error = errorOf(parameters, values);
  expect(error).toBeInstanceOf(DeaError);
  return (error as Error).message;
}

// below about 1e-308, 1 / value is infinite
const TINY = 1e-310;

test('a virtual weight restriction on a value too close to 0 stops an envelopment run', () => {
  // pyDEA: "Cannot multiply variables with NaN/inf values"
  expect(messageOf({ DEA_FORM: 'env', VIRTUAL_WEIGHT_RESTRICTIONS: 'O1 >= 0.1' }, [[2, 3], [1, TINY], [3, 5]])).toBe(
    'Virtual weight restriction on category <O1> cannot be used with the envelopment form: DMU <B> has a value too close to 0 (1e-310) in this category',
  );
});

test.each([
  ['ABS_WEIGHT_RESTRICTIONS', 'O1 >= inf'],
  ['ABS_WEIGHT_RESTRICTIONS', 'O1 <= nan'],
  ['VIRTUAL_WEIGHT_RESTRICTIONS', '-inf <= I1'],
  ['PRICE_RATIO_RESTRICTIONS', 'I1/O1 <= inf'],
])('a weight restriction needs a finite bound: %s %s', (name, constraint) => {
  // pyDEA: "Cannot multiply variables with NaN/inf values"
  expect(messageOf({ DEA_FORM: 'env', [name]: constraint })).toBe(`Weight restriction <${constraint}> needs a finite number as its bound`);
});

test.each(['inf', 'nan', '-inf'])('the multiplier tolerance must be finite: %s', (value) => {
  // pyDEA: "HiGHS: cannot add the variables, check for very large coefficients"
  expect(messageOf({ DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: value })).toBe(
    `Parameter <MULTIPLIER_MODEL_TOLERANCE> must be a finite number, not <${value}>`,
  );
});

test.each(['input', 'non', 'output'])('SBM stops on an input value too close to 0 (%s orientation)', (orientation) => {
  // pyDEA: the DMU is "Not solved: solver error" and other DMUs get wrong scores
  const run = () => messageOf({ DEA_FORM: 'env', MODEL_TYPE: 'SBM', ORIENTATION: orientation }, [[2, 3], [TINY, 2], [3, 5]]);
  if (orientation === 'output') {
    // output orientation does not divide by inputs: every DMU is unbounded, as in pyDEA
    expect(errorOf({ DEA_FORM: 'env', MODEL_TYPE: 'SBM', ORIENTATION: orientation }, [[2, 3], [TINY, 2], [3, 5]])).toBeUndefined();
  } else {
    expect(run()).toBe('SBM cannot be solved for DMU <B>: its value of category <I1> is too close to 0 (1e-310)');
  }
});

test.each([
  ['a data value of 1e16', { DEA_FORM: 'env' }, [[2, 3], [1, 1e16], [3, 5]], 'constraints'],
  ['a multiplier tolerance of 1e25', { DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: '1e25' }, data.values, 'variables'],
] as const)('values HiGHS refuses stop the run: %s', (_, parameters, values, what) => {
  // pyDEA: "HiGHS: cannot add the <what>, check for very large coefficients"
  expect(messageOf({ ...parameters }, values.map((r) => [...r]))).toBe(
    `The solver cannot accept the LP's ${what}: check the data and parameters for very large values (1e15 or more) or values very close to 0`,
  );
});

test('an LP that HiGHS fails to solve is a solver error, and the run goes on', () => {
  // pyDEA writes "Not solved: solver error" for every DMU
  const result = runDea(
    highs,
    data,
    makeParameters({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', DEA_FORM: 'env', ABS_WEIGHT_RESTRICTIONS: 'O1 >= 1e25' }),
  );
  expect(result.models[0]!.dmus.map((d) => d.status)).toEqual(['error', 'error', 'error']);
});
