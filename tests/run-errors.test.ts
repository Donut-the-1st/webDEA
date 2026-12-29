/**
 * Errors pyDEA reports, and weight restrictions, that no reference case
 * covers. pyDEA's messages were checked by running its CLI (b3d7870) on the
 * same data and parameters; where webDEA's message is clearer,
 * docs/differences.md lists it. The tests of price ratios without a valid
 * score, bounds of 0 and repeated bounds follow pyDEA's own tests of 5c515d1,
 * d1bf3ae and 603d8fb.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { DeaError, makeParameters, runDea } from '../src/core/index.ts';
import type { DeaData, SourceData } from '../src/core/index.ts';
import { createBounds } from '../src/core/restrictions.ts';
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

/** The message of a run stopped by one weight restriction. */
const oneProblem = (kind: string, restriction: string, reason: string) =>
  `1 weight restriction can't be used. Correct or delete it, then run again.\n${kind} <${restriction}>: ${reason}`;

test.each([
  ['O1 >= abc', 'Weight restriction <O1 >= abc> needs a number as its bound, not <abc>'],
  ['O1 >= 1e20', 'The bound of weight restriction <O1 >= 1e20> is too large for the solver: it must be less than 1e+20'],
  ['-1e25 <= O1', 'The bound of weight restriction <-1e25 <= O1> is too large for the solver: it must be less than 1e+20'],
])('a weight restriction needs a number below 1e20 as its bound: %s', (constraint, message) => {
  expect(messageOf({ DEA_FORM: 'env', ABS_WEIGHT_RESTRICTIONS: constraint })).toBe(oneProblem('Absolute', constraint, message));
});

test('the multiplier tolerance must not be negative', () => {
  // pyDEA b3d7870's message
  expect(messageOf({ DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: ' -1 ' })).toBe('Parameter <MULTIPLIER_MODEL_TOLERANCE> must be 0 or more, not <-1>');
});

test.each([
  ['ABS_WEIGHT_RESTRICTIONS', 'O1 >= inf', 'Absolute'],
  ['ABS_WEIGHT_RESTRICTIONS', 'O1 <= nan', 'Absolute'],
  ['VIRTUAL_WEIGHT_RESTRICTIONS', '-inf <= I1', 'Virtual'],
  ['PRICE_RATIO_RESTRICTIONS', 'I1/O1 <= inf', 'Price ratio'],
])('a weight restriction needs a finite bound: %s %s', (name, constraint, kind) => {
  expect(messageOf({ DEA_FORM: 'env', [name]: constraint })).toBe(oneProblem(kind, constraint, `Weight restriction <${constraint}> needs a finite number as its bound`));
});

describe('a run with weight restrictions that cannot be used', () => {
  /** The error of a run on x (input), y (output) and z, in which C has no x. */
  const messageOfThree = (parameters: Record<string, string>): string => {
    const three = { dmus: ['A', 'B', 'C'], categories: ['x', 'y', 'z'], values: [[1, 10, 3], [4, 1, 2], [null, 5, 1]] };
    try {
      runDea(highs, three, makeParameters({ INPUT_CATEGORIES: 'x', OUTPUT_CATEGORIES: 'y', DEA_FORM: 'env', RETURN_TO_SCALE: 'VRS', ORIENTATION: 'input', ...parameters }));
    } catch (error) {
      expect(error).toBeInstanceOf(DeaError);
      return (error as Error).message;
    }
    return 'no error';
  };

  test('stops, and names each in the order written', () => {
    expect(messageOfThree({ ABS_WEIGHT_RESTRICTIONS: 'z <= 1; x <= 5; Staf <= 0.05' })).toBe(
      "2 weight restrictions can't be used. Correct or delete them, then run again.\n" +
        'Absolute <z <= 1>: z is not chosen as an input or output.\n' +
        'Absolute <Staf <= 0.05>: There is no column called Staf.',
    );
  });

  test('stops before the missing values are looked at', () => {
    // this value of the option stops a run when C's missing x is looked at
    const values = { MISSING_VALUES: 'other' };
    expect(messageOfThree(values)).toContain('Parameter MISSING_VALUES must be');
    expect(messageOfThree({ ...values, ABS_WEIGHT_RESTRICTIONS: 'Staf <= 0.05' })).toBe(oneProblem('Absolute', 'Staf <= 0.05', 'There is no column called Staf.'));
  });

  test('asks for an input and an output first', () => {
    for (const none of ['INPUT_CATEGORIES', 'OUTPUT_CATEGORIES']) {
      expect(messageOfThree({ [none]: '', ABS_WEIGHT_RESTRICTIONS: 'Staf <= 0.05; x <= 5; y <= 5' })).toBe('Both input and output categories must be specified');
    }
  });

  test.each([
    ['x <= 5', 'SBM cannot be combined with weight restrictions'],
    ['Staf <= 5', oneProblem('Absolute', 'Staf <= 5', 'There is no column called Staf.')],
  ])('SBM with %s', (restriction, message) => {
    expect(messageOfThree({ MODEL_TYPE: 'SBM', ABS_WEIGHT_RESTRICTIONS: restriction })).toBe(message);
  });
});

test.each([
  ['env', 'unbounded'],
  ['multi', 'infeasible'],
])('bounds that contradict each other can be used, and leave no valid score (%s form)', (DEA_FORM, status) => {
  const dmus = dmusOf({ DEA_FORM, MULTIPLIER_MODEL_TOLERANCE: '0', ABS_WEIGHT_RESTRICTIONS: 'I1 >= 5; I1 <= 1' });
  expect(dmus.map(([s, score]) => [s, score])).toEqual([[status, undefined], [status, undefined], [status, undefined]]);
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
  ['an absolute bound of 9e19', { DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: '0', ABS_WEIGHT_RESTRICTIONS: 'O1 >= 9e19' }, data.values, 'constraints'],
  ['a multiplier tolerance of 1e25', { DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: '1e25' }, data.values, 'variables'],
] as const)('values HiGHS refuses stop the run: %s', (_, parameters, values, what) => {
  // pyDEA: "HiGHS: cannot add the <what>, check for very large coefficients"
  expect(messageOf({ ...parameters }, values.map((r) => [...r]))).toBe(
    `The solver cannot accept the linear program: check the data and the weight restrictions for very large values (1e15 or more) or values very close to 0. (HiGHS: cannot add the ${what}, check for very large coefficients)`,
  );
});

test.each(['env', 'multi'])('a price ratio of 1e16 stops the run (%s)', (form) => {
  // pyDEA 0b63c19 gives the same message (tests/scaling.test.ts covers the limits)
  expect(messageOf({ DEA_FORM: form, MULTIPLIER_MODEL_TOLERANCE: '0', PRICE_RATIO_RESTRICTIONS: 'O1/I1 >= 1e16' })).toBe(
    "Price ratio restriction <O1/I1 >= 1e16> can't be used, because its bound is far too large or far too small for the values of O1 and I1. " +
      'Check that the bound is in the units of the data, then correct it or remove the restriction.',
  );
});

test('a data value of 1e16 is solved', () => {
  // the models divide it by its scale (scaling.ts). pyDEA gives the same scores
  const dmus = dmusOf({ DEA_FORM: 'env' }, [[2, 3], [1, 1e16], [3, 5]]);
  expect(dmus.map(([status]) => status)).toEqual(['optimal', 'optimal', 'optimal']);
  expect(dmus.map(([, score]) => score)).toEqual([expect.closeTo(0, 9), 1, expect.closeTo(0, 9)]);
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

const VIRTUAL_Y_WARNING = 'Virtual weight restriction y >= 0.5 cannot be met: the value of y is 0 or close to 0 for this DMU';

test.each([
  // no weight can meet the restriction
  ['infeasible', [1000, 0, 500], []],
  // B's y is negligible (at most 1e-9 of A's), so it gets the warning, but it
  // is above 1e-9, so it is not taken as 0 in the LP. VRS with y >= 0.5 lets
  // outputs come from no inputs, so B's LP value is negative
  [
    'negativeScore',
    [1000, 1e-6, 500],
    [
      'weights returned by the solver are inconsistent (objective gap 0, worst violation 0, cancellation ratio 1e+09) and no consistent optimal solution could be selected',
      'the optimal value of the LP is -5e+08, which is not a valid efficiency score: the weight restrictions are inconsistent with the data (they let outputs be produced from no inputs) and need reviewing',
    ],
  ],
  [
    'negativeScore',
    [1.4, 1.3e-9, 0.7],
    [
      'weights returned by the solver are inconsistent (objective gap 0, worst violation 0, cancellation ratio 1.08e+09) and no consistent optimal solution could be selected',
      'the optimal value of the LP is -5.38462e+08, which is not a valid efficiency score: the weight restrictions are inconsistent with the data (they let outputs be produced from no inputs) and need reviewing',
    ],
  ],
] as const)('a DMU with no valid score also gets the virtual restriction warning (%s, y = %j)', (status, y, warnings) => {
  // pyDEA explains virtual restrictions for every status but optimal, and
  // gives the same statuses, scores and warnings
  const dmus = runDea(
    highs,
    { dmus: ['A', 'B', 'C'], categories: ['x', 'y'], values: [[1, y[0]], [4, y[1]], [2, y[2]]] },
    makeParameters({ INPUT_CATEGORIES: 'x', OUTPUT_CATEGORIES: 'y', RETURN_TO_SCALE: 'VRS', ORIENTATION: 'input', DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: '0', VIRTUAL_WEIGHT_RESTRICTIONS: 'y >= 0.5' }),
  ).models[0]!.dmus;
  expect(dmus.map((d) => [d.status, d.efficiency, d.warnings ?? []])).toEqual([
    ['optimal', 1, []],
    [status, undefined, [...warnings, VIRTUAL_Y_WARNING]],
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

/** The data of pyDEA's tests of bounds of 0 (tests/test_weight_restrictions.py), null being a missing value. */
type Rows = Record<string, { I1: number | null; I2: number | null; O1: number | null }>;
const ZERO_BOUNDS: Rows = {
  A: { I1: 2, I2: 5, O1: 1 },
  B: { I1: 4, I2: 2, O1: 3 },
  C: { I1: 3, I2: 3, O1: 2 },
  D: { I1: 6, I2: 1, O1: 4 },
};
/** O1 / I2 of each DMU, divided by D's, the largest. */
const WITHOUT_I1 = { A: 0.05, B: 0.375, C: 1 / 6, D: 1 };
const FORMS = ['env', 'multi'];
const UPPER_BOUNDS_OF_0 = [
  ['ABS_WEIGHT_RESTRICTIONS', 'I1 <= 0'],
  ['VIRTUAL_WEIGHT_RESTRICTIONS', '0 >= I1'],
  ['PRICE_RATIO_RESTRICTIONS', 'I1/I2 <= 0'],
] as const;

/** The DMUs of the first model for CRS, input orientation and tolerance 0, with missing values coded by dummy values. */
function solveRows(rows: Rows, parameters: Record<string, string>) {
  const categories = ['I1', 'I2', 'O1'] as const;
  return runDea(
    highs,
    { dmus: Object.keys(rows), categories: [...categories], values: Object.values(rows).map((row) => categories.map((c) => row[c])) },
    makeParameters({
      INPUT_CATEGORIES: 'I1;I2',
      OUTPUT_CATEGORIES: 'O1',
      RETURN_TO_SCALE: 'CRS',
      ORIENTATION: 'input',
      MULTIPLIER_MODEL_TOLERANCE: '0',
      MISSING_VALUES: 'dummy values',
      ...parameters,
    }),
  ).models[0]!.dmus;
}

/** Each DMU's score, or null if it has no valid one. */
const scoresOfRows = (rows: Rows, parameters: Record<string, string>): Record<string, number | null> =>
  Object.fromEntries(solveRows(rows, parameters).map((d) => [d.name, d.status === 'optimal' ? d.efficiency! : null]));

const near = (scores: Record<string, number | null>) =>
  Object.fromEntries(Object.entries(scores).map(([name, score]) => [name, score === null ? null : expect.closeTo(score, 9)]));

/** ZERO_BOUNDS with other values for one DMU. The DMU `first` comes first, because the LP is created for the first DMU. */
function changed(dmu: string, first: string, values: Partial<Rows[string]>): Rows {
  const names = Object.keys(ZERO_BOUNDS).sort((a, b) => Number(b === first) - Number(a === first));
  return Object.fromEntries(names.map((name) => [name, { ...ZERO_BOUNDS[name]!, ...(name === dmu ? values : {}) }]));
}

describe.each(FORMS)('weight restrictions with a bound of 0 (%s form)', (DEA_FORM) => {
  test.each(UPPER_BOUNDS_OF_0)('an upper bound of 0 leaves the input out: %s %s', (name, restriction) => {
    expect(scoresOfRows(ZERO_BOUNDS, { DEA_FORM, [name]: restriction })).toEqual(near(WITHOUT_I1));
  });

  test.each([
    ['ABS_WEIGHT_RESTRICTIONS', 'I1 >= 0'],
    ['VIRTUAL_WEIGHT_RESTRICTIONS', 'I1 >= 0'],
    ['PRICE_RATIO_RESTRICTIONS', 'I1/I2 >= 0'],
  ])('a lower bound of 0 changes nothing: %s %s', (name, restriction) => {
    expect(scoresOfRows(ZERO_BOUNDS, { DEA_FORM, [name]: restriction })).toEqual(near(scoresOfRows(ZERO_BOUNDS, { DEA_FORM })));
  });

  test.each(['ABS_WEIGHT_RESTRICTIONS', 'VIRTUAL_WEIGHT_RESTRICTIONS'])('upper bounds of 0 on every input leave no valid score: %s', (name) => {
    expect(scoresOfRows(ZERO_BOUNDS, { DEA_FORM, [name]: 'I1 <= 0; I2 <= 0' })).toEqual({ A: null, B: null, C: null, D: null });
  });

  describe.each(['A', 'D'])('with a missing value, %s being the first DMU', (first) => {
    test.each(UPPER_BOUNDS_OF_0)('of the other input: %s %s', (name, restriction) => {
      // D has no I2, so it is no peer of the others, and B has the largest
      // O1 / I2, 1.5. D itself has only I1. Its weight is 0, so no input is
      // left and D has no valid score, except with the price ratio, which is
      // relaxed for D: its O1 / I1 is 4 / 6, B's 3 / 4
      const scoreOfD = name === 'PRICE_RATIO_RESTRICTIONS' ? 8 / 9 : null;
      expect(scoresOfRows(changed('D', first, { I2: null }), { DEA_FORM, [name]: restriction })).toEqual(
        near({ A: 2 / 15, B: 1, C: 4 / 9, D: scoreOfD }),
      );
    });

    test.each(UPPER_BOUNDS_OF_0)('of the restricted input, which relaxes the bound: %s %s', (name, restriction) => {
      // D has no I1, so it is no peer of the others. D has the largest
      // O1 / I2 itself, so its score is 1
      expect(scoresOfRows(changed('D', first, { I1: null }), { DEA_FORM, [name]: restriction })).toEqual(near({ A: 2 / 15, B: 1, C: 4 / 9, D: 1 }));
    });
  });

  test('an upper bound of 0 when the first DMU has the value 0', () => {
    // the virtual weight of A's I1 is 0 at any weight, so the bound does not
    // hold A back. For the other DMUs the weight of I1 is 0
    expect(scoresOfRows(changed('A', 'A', { I1: 0 }), { DEA_FORM, VIRTUAL_WEIGHT_RESTRICTIONS: 'I1 <= 0' })).toEqual(near({ ...WITHOUT_I1, A: 1 }));
  });

  test('a virtual lower bound of 0 is met by a value of 0, so no warning names it', () => {
    // I1 >= 5 cannot be met, because the virtual inputs add up to 1
    const b = solveRows(changed('B', 'A', { O1: 0 }), { DEA_FORM, VIRTUAL_WEIGHT_RESTRICTIONS: 'O1 >= 0; I1 >= 5' }).find((d) => d.name === 'B')!;
    expect(b.status).not.toBe('optimal');
    expect(b.warnings ?? []).toEqual([]);
  });
});

/** Every order of the items. */
const permutations = <T>(items: readonly T[]): T[][] =>
  items.length ? items.flatMap((item, i) => permutations(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest])) : [[]];

describe('repeated bounds on the same category or price ratio', () => {
  test.each(permutations(['I1 >= 0.22', '0.01 <= I1', 'I1 <= 5', 'I1 <= 7']).map((lines) => [lines]))('the stricter is used: %j', (lines) => {
    expect(createBounds(lines, new Set(['I1']))).toEqual([{ key: { kind: 'category', category: 'I1' }, lower: 0.22, upper: 5 }]);
  });

  test.each(permutations(['I1/I2 >= 0.22', '0.01 <= I1/I2', 'I1/I2 <= 5', '7 >= I1 / I2']).map((lines) => [lines]))('the stricter is used: %j', (lines) => {
    expect(createBounds(lines, new Set(['I1', 'I2']))).toEqual([{ key: { kind: 'ratio', numerator: 'I1', denominator: 'I2' }, lower: 0.22, upper: 5 }]);
  });

  test('bounds of 0 and below', () => {
    const lines = ['I1 >= -1', 'I1 >= 0', 'I1 <= 0', 'I1 <= 3'];
    for (const order of [lines, lines.toReversed()]) {
      expect(createBounds(order, new Set(['I1']))).toEqual([{ key: { kind: 'category', category: 'I1' }, lower: 0, upper: 0 }]);
    }
  });

  test.each(FORMS.flatMap((form) => ['Out1 >= 0.22; Out1 >= 0.01', 'Out1 >= 0.01; Out1 >= 0.22'].map((restrictions) => [form, restrictions])))(
    'the score does not depend on the order (%s form): %s',
    (DEA_FORM, restrictions) => {
      // C's score is the largest 2 u1 + 2 u2 with u1 >= 0.22 and 4 u1 + u2 <= 1
      // (B): u2 = 0.12. With u1 >= 0.01 it is 0.736842
      const { dmus } = runDea(
        highs,
        { dmus: ['A', 'B', 'C'], categories: ['I1', 'Out1', 'Out2'], values: [[1, 1, 5], [1, 4, 1], [1, 2, 2]] },
        makeParameters({
          INPUT_CATEGORIES: 'I1',
          OUTPUT_CATEGORIES: 'Out1;Out2',
          RETURN_TO_SCALE: 'CRS',
          ORIENTATION: 'input',
          DEA_FORM,
          MULTIPLIER_MODEL_TOLERANCE: '0',
          ABS_WEIGHT_RESTRICTIONS: restrictions,
        }),
      ).models[0]!;
      expect(dmus.find((d) => d.name === 'C')!.efficiency).toBeCloseTo(0.68, 9);
    },
  );
});

test.each(['<= 0.25', '>= 4'])('price ratios whose names join to the same text are told apart: %s', (bound) => {
  // "a" and "b_and_c", and "a_and_b" and "c", both join to "a_and_b_and_c"
  const similar = ['a', 'b_and_c', 'a_and_b', 'c'];
  const scores = (DEA_FORM: string, inputs: string[], ratios: [number, number][]) =>
    runDea(
      highs,
      { dmus: ['A', 'B', 'C', 'D'], categories: [...inputs, 'O1'], values: [[1, 6, 8, 8, 1], [3, 1, 9, 9, 1], [8, 8, 1, 6, 1], [9, 9, 3, 1, 1]] },
      makeParameters({
        INPUT_CATEGORIES: inputs.join(';'),
        OUTPUT_CATEGORIES: 'O1',
        RETURN_TO_SCALE: 'CRS',
        ORIENTATION: 'input',
        DEA_FORM,
        MULTIPLIER_MODEL_TOLERANCE: '0',
        PRICE_RATIO_RESTRICTIONS: ratios.map(([i, j]) => `${inputs[i]}/${inputs[j]} ${bound}`).join('; '),
      }),
    ).models[0]!.dmus.map((d) => d.efficiency!);
  const near = (values: number[]) => values.map((value) => expect.closeTo(value, 9));
  const expected = scores('env', ['p', 'q', 'r', 's'], [[0, 1], [2, 3]]);
  for (const form of FORMS) {
    expect(scores(form, similar, [[0, 1], [2, 3]]), form).toEqual(near(expected));
    // each ratio changes a score
    for (const one of [[0, 1], [2, 3]] as [number, number][]) expect(scores(form, similar, [one]), form).not.toEqual(near(expected));
  }
});

describe('two phase with weight restrictions', () => {
  const TWO_PHASE =
    "Two phase can't be used with absolute or virtual weight restrictions, because its peers and targets would be wrong. Turn off two phase, or remove the restrictions.";
  const twoInputs: DeaData = {
    dmus: ['A', 'B', 'C', 'D'],
    categories: ['I1', 'I2', 'O1'],
    values: [[1, 4, 1], [4, 1, 1], [4, 4, 1], [2, 8, 1]],
  };
  const run = (parameters: Record<string, string>) =>
    runDea(highs, twoInputs, makeParameters({ INPUT_CATEGORIES: 'I1;I2', OUTPUT_CATEGORIES: 'O1', DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', MAXIMIZE_SLACKS: 'yes', ...parameters }));
  const thrownBy = (parameters: Record<string, string>): unknown => {
    try {
      run(parameters);
    } catch (error) {
      expect(error).toBeInstanceOf(DeaError);
      return (error as Error).message;
    }
    return 'no error';
  };

  test.each([
    ['ABS_WEIGHT_RESTRICTIONS', 'I1 <= 0.3'],
    ['VIRTUAL_WEIGHT_RESTRICTIONS', 'I1 >= 0.2'],
  ])('is refused: %s', (name, restriction) => {
    expect(thrownBy({ [name]: restriction })).toBe(TWO_PHASE);
  });

  test('keeps the first phase scores with a price ratio', () => {
    const models = (MAXIMIZE_SLACKS: string) => run({ MAXIMIZE_SLACKS, PRICE_RATIO_RESTRICTIONS: 'I1/I2 <= 2' }).models;
    const scores = (outcomes: ReturnType<typeof models>) => outcomes[0]!.dmus.map((d) => d.efficiency!);
    const one = scores(models(''));
    expect(one).toHaveLength(4);
    const two = models('yes');
    expect(two).toHaveLength(2);
    expect(scores(two)).toEqual(one.map((score) => expect.closeTo(score, 6)));
  });

  test('comes after the check of the restriction lines', () => {
    expect(thrownBy({ ABS_WEIGHT_RESTRICTIONS: 'Staf <= 0.05' })).toBe(oneProblem('Absolute', 'Staf <= 0.05', 'There is no column called Staf.'));
  });

  test('comes after the multiplier form message', () => {
    expect(thrownBy({ DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: '0', ABS_WEIGHT_RESTRICTIONS: 'I1 <= 0.3' })).toBe("Two phase model doesn't work with multiplier model");
  });

  test('comes after the SBM message', () => {
    expect(thrownBy({ MODEL_TYPE: 'SBM', ABS_WEIGHT_RESTRICTIONS: 'I1 <= 0.3' })).toBe('SBM cannot be combined with two phase (SBM already maximises the slacks), weight restrictions');
  });
});

describe('a categorical variable that is also an input or output', () => {
  const message = (name: string) => `Category <${name}> can't be the categorical variable, because it is also an input or output.`;

  test.each([
    ['input', 'I1'],
    ['output', 'O1'],
    ['input, with spaces around the name', ' I1 '],
  ])('stops the run: %s', (_, name) => {
    expect(messageOf({ DEA_FORM: 'env', CATEGORICAL_CATEGORY: name })).toBe(message(name.trim()));
  });

  test('comes before bad values, weight restrictions, missing values and options', () => {
    const parameters = { CATEGORICAL_CATEGORY: 'I1', ABS_WEIGHT_RESTRICTIONS: 'Staf <= 1', MISSING_VALUES: 'no such value', DEA_FORM: 'no such form' };
    expect(messageOf(parameters, [[-2, 3], [1, 0], [3, 5]])).toBe(message('I1'));
  });

  test('comes after repeated DMU names', () => {
    const repeated = { ...data, dmus: ['A', 'B', 'A'] };
    const parameters = makeParameters({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', CATEGORICAL_CATEGORY: 'I1' });
    expect(() => runDea(highs, repeated, parameters)).toThrow('Some DMUs have the same name');
  });

  test('a name that is only part of an input is another name', () => {
    expect(messageOf({ DEA_FORM: 'env', CATEGORICAL_CATEGORY: 'I' })).toBe('Category <I> does not exist');
  });
});

describe('several bounds on a price ratio with a weakly disposable denominator', () => {
  // with I2 weakly disposable, its weight can be negative. A larger upper bound
  // or a smaller lower bound on I3/I2 is then the stricter one
  const ratioData: SourceData = {
    dmus: ['A', 'B', 'C'],
    categories: ['I1', 'I2', 'I3', 'O1'],
    values: [[1, 1, 1, 3], [2, 6, 6, 3], [3, 5, 2, 5]],
  };
  const run = (DEA_FORM: string, restrictions: string, parameters: Record<string, string> = {}, source: SourceData = ratioData) =>
    runDea(
      highs,
      source,
      makeParameters({
        INPUT_CATEGORIES: 'I1;I2;I3',
        OUTPUT_CATEGORIES: 'O1',
        RETURN_TO_SCALE: 'CRS',
        ORIENTATION: 'input',
        MULTIPLIER_MODEL_TOLERANCE: '0',
        WEAKLY_DISPOSAL_CATEGORIES: 'I2',
        DEA_FORM,
        PRICE_RATIO_RESTRICTIONS: restrictions,
        ...parameters,
      }),
    ).models;
  const scores = (...args: Parameters<typeof run>) => Object.fromEntries(run(...args)[0]!.dmus.map((d) => [d.name, d.efficiency]));
  /** The bounds the LP is built from, in order. */
  const bounds = (...args: Parameters<typeof run>) =>
    run(...args)[0]!.spec.priceRatioBounds.map(({ key, lower, upper }) => [key.kind === 'ratio' ? `${key.numerator}/${key.denominator}` : key.category, lower, upper]);
  const nearScores = (expected: Record<string, number>) => Object.fromEntries(Object.entries(expected).map(([name, value]) => [name, expect.closeTo(value, 9)]));

  describe.each(FORMS)('%s form', (form) => {
    test.each(['I3/I2 <= 0; I3/I2 <= 0.5', 'I3/I2 <= 0.5; I3/I2 <= 0'])('every upper bound is used: %s', (restrictions) => {
      // 0.5 keeps the weight of I2 from being negative, then 0 leaves out I3.
      // The best weight of I2 is 0, so the scores compare O1 / I1 with A's
      expect(scores(form, restrictions)).toEqual(nearScores({ A: 1, B: 1 / 2, C: 5 / 9 }));
      // with 0 alone, I2 has a negative weight
      expect(scores(form, 'I3/I2 <= 0')).toEqual(nearScores({ A: 1, B: 1, C: 2 / 3 }));
    });

    test.each(['I3/I2 >= -0.5; I3/I2 >= -2', 'I3/I2 >= -2; I3/I2 >= -0.5'])('every lower bound is used: %s', (restrictions) => {
      // -2 keeps the sum s of the weights of I2 and I3 from being negative. B
      // has 2 * w1 + 6 * s for the same output as A's w1 + s: 1 / 2 at most
      expect(scores(form, restrictions)).toEqual(nearScores({ A: 1, B: 1 / 2, C: 1 }));
      expect(scores(form, 'I3/I2 >= -0.5')).toEqual(nearScores({ A: 1, B: 1, C: 1 }));
    });

    test.each([
      ['I3/I2 <= 0.5; I3/I2 <= 0.50; 0.5 >= I3/I2', 'I3/I2 <= 0.5'],
      ['I3/I2 >= -2; -2.0 <= I3/I2', 'I3/I2 >= -2'],
    ])('equal bounds give one constraint: %s', (repeated, single) => {
      expect(bounds(form, repeated)).toEqual(bounds(form, single));
      expect(run(form, repeated)[0]!.dmus).toEqual(run(form, single)[0]!.dmus);
    });

    test.each(['', 'I1', 'I3', 'I1;I3;O1'])('only the stricter is used if the denominator is not weakly disposable: <%s>', (WEAKLY_DISPOSAL_CATEGORIES) => {
      const repeated = 'I3/I2 <= 0.5; I3/I2 <= 0; I3/I2 >= -2; I3/I2 >= -0.5';
      expect(bounds(form, repeated, { WEAKLY_DISPOSAL_CATEGORIES })).toEqual([['I3/I2', -0.5, 0]]);
      expect(run(form, repeated, { WEAKLY_DISPOSAL_CATEGORIES })[0]!.dmus).toEqual(run(form, 'I3/I2 <= 0; I3/I2 >= -0.5', { WEAKLY_DISPOSAL_CATEGORIES })[0]!.dmus);
    });

    test('the further bounds come after the first ones, in the order typed', () => {
      expect(bounds(form, 'I3/I2 <= 0.5; I1/I2 <= 9; I3/I2 <= 0; I1/I2 <= 4; I3/I2 <= 3; I1/I2 <= 7')).toEqual([
        ['I3/I2', null, 0],
        ['I1/I2', null, 4],
        ['I3/I2', null, 0.5],
        ['I1/I2', null, 9],
        ['I3/I2', null, 3],
        ['I1/I2', null, 7],
      ]);
    });

    test('every bound is relaxed for a missing value', () => {
      // D has no I3, so its own LP has no restriction left
      const source: SourceData = { ...ratioData, dmus: [...ratioData.dmus, 'D'], values: [...ratioData.values, [2, 3, null, 4]] };
      const options = { MISSING_VALUES: 'dummy values' };
      const restricted = scores(form, 'I3/I2 <= 0; I3/I2 <= 0.5', options, source);
      // D is no peer of the others
      expect(restricted).toEqual(nearScores({ A: 1, B: 1 / 2, C: 5 / 9, D: scores(form, '', options, source).D! }));
    });

    test('peel the onion', () => {
      // A alone is efficient, then C (5 / 3 against B's 3 / 2 for O1 / I1)
      const { dmus } = run(form, 'I3/I2 <= 0; I3/I2 <= 0.5', { PEEL_THE_ONION: 'yes' })[0]!;
      expect(dmus.map((d) => d.onionRank)).toEqual([1, 3, 2]);
      // with 0 alone, B is efficient in the first tier
      expect(run(form, 'I3/I2 <= 0', { PEEL_THE_ONION: 'yes' })[0]!.dmus[1]!.onionRank).toBe(1);
    });
  });

  test.each<Record<string, string>>([{ MAXIMIZE_SLACKS: 'yes' }, { USE_SUPER_EFFICIENCY: 'yes' }, { MAXIMIZE_SLACKS: 'yes', USE_SUPER_EFFICIENCY: 'yes' }])(
    'with two phase and super efficiency: %j',
    (options) => {
      // without itself, A is compared with C and B by I2 alone: 3 / 1 against
      // C's 5 / 5, the larger one
      const A = 'USE_SUPER_EFFICIENCY' in options ? 3 : 1;
      expect(run('env', 'I3/I2 <= 0; I3/I2 <= 0.5', options)).toHaveLength('MAXIMIZE_SLACKS' in options ? 2 : 1);
      expect(scores('env', 'I3/I2 <= 0; I3/I2 <= 0.5', options)).toEqual(nearScores({ A, B: 1 / 2, C: 5 / 9 }));
    },
  );
});

describe('a second phase without a solution', () => {
  // the cases of pyDEA's tests/test_unbounded_second_phase.py: B/A <= 0 makes
  // the weight of B 0, so its slack has no limit
  const NOTE =
    'The second phase has no solution, because a slack can grow without limit. A price ratio restriction can cause this, for example if a ' +
    'bound of 0 gives a category a weight of 0. The scores of the first phase are not affected.';
  const rows = [[1, 2, 1], [2, 1, 1], [4, 4, 2], [3, 6, 2]];
  const phases = (parameters: Record<string, string>, values = rows, categories = ['A', 'B', 'O']) =>
    runDea(
      highs,
      { dmus: values.map((_, i) => 'PQSTZ'[i]!), categories, values },
      makeParameters({ INPUT_CATEGORIES: 'A;B', OUTPUT_CATEGORIES: 'O', DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', MAXIMIZE_SLACKS: 'yes', ...parameters }),
    ).models.map((model) => model.dmus.map((d) => [d.status, d.warnings ?? []]));
  const noted = rows.map(() => ['unbounded', [NOTE]]);

  test.each(['input', 'output'])('each DMU gets the note (%s orientation)', (orientation) => {
    expect(phases({ ORIENTATION: orientation, PRICE_RATIO_RESTRICTIONS: 'B/A <= 0' })).toEqual([rows.map(() => ['optimal', []]), noted]);
  });

  test.each<Record<string, string>>([{ PEEL_THE_ONION: 'yes' }, { USE_SUPER_EFFICIENCY: 'yes' }, { CATEGORICAL_CATEGORY: 'L' }])('once, also with %o', (options) => {
    const leveled = rows.map((r, i) => [...r, i < 2 ? 1 : 2]);
    expect(phases({ PRICE_RATIO_RESTRICTIONS: 'B/A <= 0', ...options }, leveled, ['A', 'B', 'O', 'L'])[1]).toEqual(noted);
  });

  test('scores of 0 are not called valid', () => {
    // O/A <= 0 makes the weight of the only output 0
    const parameters = { PRICE_RATIO_RESTRICTIONS: 'O/A <= 0' };
    expect(phases(parameters)).toEqual([rows.map(() => ['optimal', []]), noted]);
  });

  test('no note if the second phase is solved', () => {
    expect(phases({ PRICE_RATIO_RESTRICTIONS: 'B/A <= 0.5' })[1]).toEqual(rows.map(() => ['optimal', []]));
  });

  test('no note without price ratios', () => {
    // Z makes an output from nothing, so the slack of O has no limit
    const second = phases({}, [...rows, [0, 0, 1]])[1]!;
    expect(second[0]).toEqual(['unbounded', []]);
    expect(second.every(([, warnings]) => (warnings as string[]).length === 0)).toBe(true);
    // with a price ratio that is not the cause, the note names it as a possible one only
    expect(phases({ PRICE_RATIO_RESTRICTIONS: 'B/A <= 0.5' }, [...rows, [0, 0, 1]])[1]![0]).toEqual(['unbounded', [NOTE]]);
  });
});
