/**
 * Errors pyDEA reports that no reference case covers. pyDEA's messages were
 * checked by running its CLI (b3d7870) on the same data and parameters;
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

/** The status, score and warnings of each DMU of the first model. */
function dmusOf(parameters: Record<string, string>, values: number[][] = data.values) {
  const result = runDea(highs, { ...data, values }, makeParameters({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', ...parameters }));
  return result.models[0]!.dmus.map((d) => [d.status, d.efficiency, d.warnings ?? []]);
}

const VIRTUAL_ZERO = 'Virtual weight restriction O1 >= 0.1 cannot be met: the value of O1 is 0 or close to 0 for this DMU';

test.each([
  ['envelopment', { DEA_FORM: 'env' }, 'unbounded'],
  ['multiplier', { DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: '0' }, 'infeasible'],
] as const)('a virtual weight restriction on a zero value cannot be met (%s form)', (_, parameters, status) => {
  // pyDEA b3d7870 gives the same statuses, scores and warning
  expect(dmusOf({ ...parameters, VIRTUAL_WEIGHT_RESTRICTIONS: 'O1 >= 0.1' })).toEqual([
    ['optimal', 0.8999999999999999, []],
    [status, undefined, [VIRTUAL_ZERO]],
    ['optimal', 1, []],
  ]);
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

test('a virtual weight restriction on a value too close to 0 cannot be met', () => {
  // pyDEA b3d7870 gives the same statuses, scores and warning
  expect(dmusOf({ DEA_FORM: 'env', VIRTUAL_WEIGHT_RESTRICTIONS: 'O1 >= 0.1' }, [[2, 3], [1, TINY], [3, 5]])).toEqual([
    ['optimal', 0.8999999999999999, []],
    ['unbounded', undefined, [VIRTUAL_ZERO]],
    ['optimal', 1, []],
  ]);
});

test.each([
  ['O1 >= abc', 'Weight restriction <O1 >= abc> needs a number as its bound, not <abc>'],
  ['O1 >= 1e20', 'The bound of weight restriction <O1 >= 1e20> is too large for the solver: it must be less than 1e+20'],
  ['-1e25 <= O1', 'The bound of weight restriction <-1e25 <= O1> is too large for the solver: it must be less than 1e+20'],
])('a weight restriction needs a number below 1e20 as its bound: %s', (constraint, message) => {
  // pyDEA b3d7870's messages
  expect(messageOf({ DEA_FORM: 'env', ABS_WEIGHT_RESTRICTIONS: constraint })).toBe(message);
});

test('the multiplier tolerance must not be negative', () => {
  // pyDEA b3d7870's message
  expect(messageOf({ DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: ' -1 ' })).toBe('Parameter <MULTIPLIER_MODEL_TOLERANCE> must be 0 or more, not <-1>');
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

const UNBOUNDED_SBM =
  'SBM: the lambda variables and slacks of this DMU are unbounded (t = 0); its efficiency score tends to 0. This happens when a DMU with zero inputs and positive outputs is in the reference set';

test.each([
  [
    'input',
    [
      ['optimal', 0, []],
      ['optimal', 1, ['SBM: I1 is close to 0 (1e-310) and is left out of the average of slack ratios of this DMU']],
      ['optimal', 0, []],
    ],
  ],
  [
    'non',
    [
      ['optimal', 0, []],
      ['unbounded', undefined, [UNBOUNDED_SBM]],
      ['unbounded', undefined, [UNBOUNDED_SBM]],
    ],
  ],
  [
    'output',
    [
      ['unbounded', undefined, [UNBOUNDED_SBM]],
      ['unbounded', undefined, [UNBOUNDED_SBM]],
      ['unbounded', undefined, [UNBOUNDED_SBM]],
    ],
  ],
])('SBM leaves an input value too close to 0 out (%s orientation)', (orientation, expected) => {
  // pyDEA b3d7870 gives the same statuses, scores and warnings
  expect(dmusOf({ DEA_FORM: 'env', MODEL_TYPE: 'SBM', ORIENTATION: orientation }, [[2, 3], [TINY, 2], [3, 5]])).toEqual(expected);
});

test.each([
  ['a data value of 1e16', { DEA_FORM: 'env' }, [[2, 3], [1, 1e16], [3, 5]], 'constraints'],
  ['a multiplier tolerance of 1e25', { DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: '1e25' }, data.values, 'variables'],
] as const)('values HiGHS refuses stop the run: %s', (_, parameters, values, what) => {
  // pyDEA: "HiGHS: cannot add the <what>, check for very large coefficients"
  expect(messageOf({ ...parameters }, values.map((r) => [...r]))).toBe(
    `The solver cannot accept the linear program: check the data and the weight restrictions for very large values (1e15 or more) or values very close to 0. (HiGHS: cannot add the ${what}, check for very large coefficients)`,
  );
});

test('a bound just below 1e20 is solved', () => {
  // pyDEA b3d7870: every DMU is unbounded (tests/lp.test.ts covers the solver error a larger bound gave)
  expect(dmusOf({ DEA_FORM: 'env', ABS_WEIGHT_RESTRICTIONS: 'O1 >= 1e19' }).map(([status]) => status)).toEqual(['unbounded', 'unbounded', 'unbounded']);
});

test('a negligible value is judged among the DMUs of the model, as pyDEA does', async () => {
  // pyDEA's is_negligible_value takes the largest value over input_data.DMU_codes,
  // which peel the onion shrinks tier by tier, and the DMU's own value
  const { createContext, isNegligibleValue } = await import('../src/core/models.ts');
  const ctx = createContext(highs, { dmus: ['A', 'B', 'C'], categories: ['I1'], values: [[1e12], [100], [200]] });
  expect(isNegligibleValue(ctx, 1, 'I1', [0, 1, 2])).toBe(true);
  expect(isNegligibleValue(ctx, 1, 'I1', [1, 2])).toBe(false);
  // the DMU is not a member of its super efficiency model, but its value counts
  expect(isNegligibleValue(ctx, 0, 'I1', [1, 2])).toBe(false);
  expect(isNegligibleValue(ctx, 2, 'I1', [])).toBe(false);
});

test('a DMU with no valid score also gets the virtual restriction warning', () => {
  // pyDEA b3d7870 explains virtual restrictions for every status but optimal:
  // B's output (1e-6) is negligible next to A's, and VRS with y >= 0.5 lets
  // outputs come from no inputs, so B's LP value is negative. pyDEA's CLI
  // gives the same statuses, scores and warnings
  const dmus = runDea(
    highs,
    { dmus: ['A', 'B', 'C'], categories: ['x', 'y'], values: [[1, 1000], [4, 1e-6], [2, 500]] },
    makeParameters({ INPUT_CATEGORIES: 'x', OUTPUT_CATEGORIES: 'y', RETURN_TO_SCALE: 'VRS', ORIENTATION: 'input', DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: '0', VIRTUAL_WEIGHT_RESTRICTIONS: 'y >= 0.5' }),
  ).models[0]!.dmus;
  expect(dmus.map((d) => [d.status, d.efficiency, d.warnings ?? []])).toEqual([
    ['optimal', 1, []],
    [
      'negativeScore',
      undefined,
      [
        'weights returned by the solver are inconsistent (objective gap 0, worst violation 0, cancellation ratio 1e+09) and no consistent optimal solution could be selected',
        'the optimal value of the LP is -5e+08, which is not a valid efficiency score: the weight restrictions are inconsistent with the data (they let outputs be produced from no inputs) and need reviewing',
        'Virtual weight restriction y >= 0.5 cannot be met: the value of y is 0 or close to 0 for this DMU',
      ],
    ],
    ['optimal', 0, []],
  ]);
});

test.each([
  ['env', 'unbounded'],
  ['multi', 'infeasible'],
])('a price ratio that leaves no valid score (%s form)', (form, status) => {
  // the input is normalised to v = 1, so u >= 1, and B needs 3 u - v + u0 <= 0.
  // CRS: u >= 1 and 3 u <= 1 contradict each other, so no DMU has a score.
  // VRS: u0 = 1 - 3 u, so B's value is 1, and A's is at most 1 - 2 u = -1
  const result = runDea(
    highs,
    { dmus: ['A', 'B'], categories: ['I1', 'O1'], values: [[1, 1], [1, 3]] },
    makeParameters({
      INPUT_CATEGORIES: 'I1',
      OUTPUT_CATEGORIES: 'O1',
      RETURN_TO_SCALE: 'CRS;VRS',
      ORIENTATION: 'input',
      DEA_FORM: form,
      MULTIPLIER_MODEL_TOLERANCE: '0',
      PRICE_RATIO_RESTRICTIONS: 'O1/I1 >= 1',
    }),
  );
  expect(result.models.map((model) => model.dmus.map((d) => [d.name, d.status, d.efficiency]))).toEqual([
    [['A', status, undefined], ['B', status, undefined]],
    [['A', 'negativeScore', undefined], ['B', 'optimal', expect.closeTo(1, 9)]],
  ]);
});
