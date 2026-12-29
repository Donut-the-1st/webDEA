/**
 * The scales that inputs and outputs are divided by before the models are
 * solved (src/core/scaling.ts). HiGHS works with absolute tolerances, so data
 * in extreme units gave wrong scores without them. These are pyDEA's own
 * tests (tests/test_data_scales.py), on the same data.
 */
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { checkRadialResult, DeaError, makeParameters, runDea, solveEnvelopment, solveMultiplier } from '../src/core/index.ts';
import type { DeaData, ModelOutcome, RunOptions } from '../src/core/index.ts';
import { createContext, runModel } from '../src/core/models.ts';
import type { ModelSpec } from '../src/core/models.ts';
import { columnScales, dataSizes, dmuScales, nearestPowerOfTwo, ratioMultiplier, scaleOf, scaleSpec, sizesDifferGreatly } from '../src/core/scaling.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import { LpProblem } from '../src/solver/problem.ts';
import type { Constraint, Variable } from '../src/solver/problem.ts';

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** A value is null if it is missing. */
type Rows = Record<string, Record<string, number | null>>;
/** Parameters by name. `missing` is no parameter: it asks for data with missing values. */
type Options = Record<string, string> & { missing?: string };
type Factors = Record<string, number>;

const INPUTS = ['I1', 'I2'];
const OUTPUTS = ['O1', 'O2'];
const CATEGORIES = [...INPUTS, ...OUTPUTS];

const VALUES = [
  [89, 42, 55, 98], [93, 77, 13, 69], [41, 93, 16, 30], [24, 57, 70, 41], [58, 79, 23, 83], [41, 11, 37, 62],
  [45, 33, 59, 30], [19, 27, 89, 89], [66, 26, 26, 10], [10, 36, 37, 31], [31, 47, 50, 35], [79, 96, 90, 36],
];
const DATA: Record<string, Record<string, number>> = Object.fromEntries(
  VALUES.map((row, d) => [`D${String(d + 1).padStart(2, '0')}`, Object.fromEntries(CATEGORIES.map((c, k) => [c, row[k]!]))]),
);
const DMUS = Object.keys(DATA);
const FACTORS: Factors = { I1: 1e6, I2: 1e-4, O1: 1e9, O2: 1e-6 };

describe('the scales', () => {
  test.each([
    [0, 1], [1, 1], [1.4, 1], [1.5, 2], [3, 4], [1e6, 2 ** 20], [2.02e9, 2 ** 31], [1e10, 2 ** 33],
    [1e-310, 2 ** -1022], [1.7e308, 2 ** 1023],
    // each side of 2 ** e * sqrt(2), the smallest numbers, and values that are not finite
    [Math.SQRT2 - 2 ** -52, 1], [Math.SQRT2, 2], [2 ** 40 * 1.41, 2 ** 40], [2 ** 40 * 1.42, 2 ** 41], [2 ** -1022, 2 ** -1022],
    [1.5 * 2 ** -1022, 2 ** -1021], [5e-324, 2 ** -1022], [Number.MAX_VALUE, 2 ** 1023], [Infinity, 1], [Number.NaN, 1],
  ])('the power of 2 nearest to %s is %s', (largest, scale) => {
    expect(nearestPowerOfTwo(largest)).toBe(scale);
  });

  test('dummy values and other columns do not set a scale', () => {
    const data: DeaData = { dmus: ['A', 'B'], categories: ['x', 'y', 'category'], values: [[3, -6, 100], [1000, 5, 200]], missing: [[1, 'x']] };
    expect([...columnScales(createContext(highs, data), ['x', 'y'])]).toEqual([['x', 4], ['y', 8]]);
  });

  test('absolute and price ratio bounds are converted, and the specification is left as it is', () => {
    const category = (name: string) => ({ kind: 'category', category: name }) as const;
    const ratio = (numerator: string, denominator: string) => ({ kind: 'ratio', numerator, denominator }) as const;
    const spec: ModelSpec = {
      form: 'env', orientation: 'input', rts: 'CRS', inputs: ['x'], outputs: ['y'],
      nonDiscretionary: new Set(), weaklyDisposable: new Set(),
      absBounds: [{ key: category('x'), lower: 3, upper: null }, { key: category('y'), lower: null, upper: 3 }],
      virtualBounds: [{ key: category('x'), lower: 3, upper: 5 }],
      priceRatioBounds: [{ key: ratio('x', 'y'), lower: 0, upper: 3 }, { key: ratio('y', 'x'), lower: null, upper: 3 }],
      superEfficiency: false, twoPhase: false, categorical: null, tolerance: 0.001,
    };
    const before = structuredClone(spec);
    expect(scaleSpec(spec, new Map([['x', 4], ['y', 0.5]]))).toEqual({
      ...spec,
      absBounds: [{ key: category('x'), lower: 12, upper: null }, { key: category('y'), lower: null, upper: 1.5 }],
      priceRatioBounds: [{ key: ratio('x', 'y'), lower: 0, upper: 24 }, { key: ratio('y', 'x'), lower: null, upper: 0.375 }],
    });
    expect(spec).toEqual(before);
  });
});

interface Result {
  rows: Rows;
  model: ModelOutcome;
  /** Two phase only. */
  second: ModelOutcome | undefined;
  status: Record<string, string>;
  scores: Record<string, number | null>;
}

/** Runs the model chosen by options, with multiplier tolerance 0 unless options say otherwise. */
function run(rows: Rows, options: Options, inputs = INPUTS, outputs = OUTPUTS, runOptions: RunOptions = {}): Result {
  const { missing, ...parameters } = options;
  const categories = Object.keys(Object.values(rows)[0]!);
  const result = runDea(
    highs,
    { dmus: Object.keys(rows), categories, values: Object.values(rows).map((row) => categories.map((c) => row[c]!)) },
    makeParameters({
      INPUT_CATEGORIES: inputs.join(';'),
      OUTPUT_CATEGORIES: outputs.join(';'),
      DEA_FORM: 'env',
      RETURN_TO_SCALE: 'CRS',
      ORIENTATION: 'input',
      MULTIPLIER_MODEL_TOLERANCE: '0',
      ...(missing ? { MISSING_VALUES: 'dummy values' } : {}),
      ...parameters,
    }),
    runOptions,
  );
  expect(result.errors).toEqual([]);
  const model = result.models[0]!;
  expect(model.dmus.map((d) => d.name)).toEqual(Object.keys(rows));
  return {
    rows,
    model,
    second: result.models[1],
    status: Object.fromEntries(model.dmus.map((d) => [d.name, d.status])),
    scores: Object.fromEntries(model.dmus.map((d) => [d.name, d.efficiency ?? null])),
  };
}

const dmuOf = (model: ModelOutcome, name: string) => model.dmus.find((d) => d.name === name)!;

/** As pytest.approx with an absolute tolerance. */
function expectNear(got: number | null, want: number | null, tolerance: number, label = ''): void {
  if (got === null || want === null) expect(got, label).toBe(want);
  else expect(Math.abs(got - want), `${label}: ${got} instead of ${want}`).toBeLessThanOrEqual(tolerance);
}

describe('data and bounds in extreme units', () => {
  test('SBM with large outputs', () => {
    const { scores } = run({ A: { I: 1, O: 1.01e9 }, B: { I: 1, O: 2.02e9 } }, { MODEL_TYPE: 'SBM', ORIENTATION: 'output' }, ['I'], ['O']);
    expectNear(scores.A!, 0.5, 1e-6);
    expectNear(scores.B!, 1, 1e-6);
  });

  test.each(['env', 'multi'])('a price ratio with a small bound (%s)', (form) => {
    const rows = { D1: { I1: 0.002, I2: 9000000, O1: 10 }, D2: { I1: 0.004, I2: 2000000, O1: 10 }, D3: { I1: 0.008, I2: 1000000, O1: 10 } };
    const { scores } = run(rows, { DEA_FORM: form, PRICE_RATIO_RESTRICTIONS: 'I2/I1 >= 5e-10' }, INPUTS, ['O1']);
    expectNear(scores.D1!, 0.005 / 0.0065, 1e-6);
  });

  test('price ratios on large values', () => {
    const rows = {
      P: { I1: 91920600000, I2: 10950000000, I3: 36000, O1: 184365200000, O2: 346200000 },
      Q: { I1: 91296000000, I2: 40436000000, I3: 82000, O1: 110009000000, O2: 6470000000 },
    };
    const { scores } = run(
      rows,
      { RETURN_TO_SCALE: 'VRS', ORIENTATION: 'output', PRICE_RATIO_RESTRICTIONS: 'I1/I2 >= 0.2; I1/I2 <= 5; O1/O2 >= 0.1' },
      ['I1', 'I2', 'I3'],
    );
    expectNear(scores.Q!, 0.930158, 1e-6);
  });

  test('a virtual restriction that cannot be met', () => {
    const rows = { D1: { I1: 4000000, O1: 200, O2: 4000000 }, D2: { I1: 4000000, O1: 800, O2: 6000000 } };
    const { scores } = run(rows, { VIRTUAL_WEIGHT_RESTRICTIONS: 'I1 >= 0.16; O1 >= 0.3' }, ['I1']);
    expect(scores.D1).toBeNull();
    expectNear(scores.D2!, 1, 1e-6);
  });
});

function times(rows: Rows, factors: Factors): Rows {
  return Object.fromEntries(
    Object.entries(rows).map(([dmu, row]) => [
      dmu,
      Object.fromEntries(Object.entries(row).map(([c, value]) => [c, value === null ? null : value * (factors[c] ?? 1)])),
    ]),
  );
}

/** Converts the bounds of weight restrictions to data multiplied by factors. */
function convert(options: Options, factors: Factors): Options {
  const converted = { ...options };
  for (const name of ['ABS_WEIGHT_RESTRICTIONS', 'PRICE_RATIO_RESTRICTIONS']) {
    if (!options[name]) continue;
    converted[name] = options[name]
      .split('; ')
      .map((text) => {
        const [left, sign, bound] = text.split(' ') as [string, string, string];
        const [numerator, denominator] = left.split('/') as [string, string?];
        return `${left} ${sign} ${Number(bound) * ((denominator ? factors[denominator]! : 1) / factors[numerator]!)}`;
      })
      .join('; ');
  }
  return converted;
}

/** The options that the tests of units run, by name. */
function unitOptions(): Record<string, Options> {
  const options: Record<string, Options> = {};
  for (const form of ['env', 'multi']) {
    for (const orientation of ['input', 'output']) {
      const base = { DEA_FORM: form, ORIENTATION: orientation };
      for (const rts of ['CRS', 'VRS', 'NIRS', 'NDRS']) options[`${form} ${rts} ${orientation}`] = { ...base, RETURN_TO_SCALE: rts };
      for (const rts of ['CRS', 'VRS']) {
        const add = (name: string, more: Options) => (options[`${form} ${name} ${rts} ${orientation}`] = { ...base, RETURN_TO_SCALE: rts, ...more });
        add('absolute', { ABS_WEIGHT_RESTRICTIONS: 'I1 >= 0.004; I2 <= 0.02; O1 >= 0.002; O2 <= 0.012' });
        add('virtual', { VIRTUAL_WEIGHT_RESTRICTIONS: 'I1 >= 0.3; I2 <= 0.9; O1 >= 0.2; O2 <= 0.7' });
        add('ratio', { PRICE_RATIO_RESTRICTIONS: 'I1/I2 >= 0.5; I1/I2 <= 2; O1/O2 >= 0.8' });
        add('ratio of an output and an input', { PRICE_RATIO_RESTRICTIONS: 'O1/I1 >= 0.3' });
        add('two bounds, weakly disposable', { WEAKLY_DISPOSAL_CATEGORIES: 'I2', PRICE_RATIO_RESTRICTIONS: 'I1/I2 <= 3; I1/I2 <= 0.5' });
        add('weakly disposable', { WEAKLY_DISPOSAL_CATEGORIES: 'I2;O2' });
        add('non-discretionary', { NON_DISCRETIONARY_CATEGORIES: orientation === 'input' ? 'I2' : 'O2' });
        add('super efficiency', { USE_SUPER_EFFICIENCY: 'yes' });
        add('peel', { PEEL_THE_ONION: 'yes' });
        add('categorical', { CATEGORICAL_CATEGORY: 'level' });
        add('dummy values', { missing: 'yes' });
        add('dummy values, absolute', { missing: 'yes', ABS_WEIGHT_RESTRICTIONS: 'I1 >= 0.004; O2 <= 0.012' });
        add('dummy values, virtual', { missing: 'yes', VIRTUAL_WEIGHT_RESTRICTIONS: 'I1 >= 0.3; O2 <= 0.7' });
        add('dummy values, ratio', { missing: 'yes', PRICE_RATIO_RESTRICTIONS: 'I1/I2 >= 0.5; O1/O2 >= 0.8' });
        if (form === 'env') {
          add('two phase', { MAXIMIZE_SLACKS: 'yes' });
          add('two phase, ratio', { MAXIMIZE_SLACKS: 'yes', PRICE_RATIO_RESTRICTIONS: 'I1/I2 >= 0.5' });
        }
      }
    }
  }
  const sbm: Record<string, Options> = {
    '': {},
    ' dummy values': { missing: 'yes' },
    ' weakly disposable': { WEAKLY_DISPOSAL_CATEGORIES: 'I2' },
    ' peel': { PEEL_THE_ONION: 'yes' },
    ' categorical': { CATEGORICAL_CATEGORY: 'level' },
  };
  for (const orientation of ['input', 'output', 'non']) {
    for (const rts of ['CRS', 'VRS', 'NIRS', 'NDRS']) {
      for (const [name, more] of Object.entries(sbm)) {
        options[`SBM ${rts} ${orientation}${name}`] = { MODEL_TYPE: 'SBM', RETURN_TO_SCALE: rts, ORIENTATION: orientation, ...more };
      }
    }
  }
  return options;
}

const OPTIONS = unitOptions();

/** Runs options on DATA, or on DATA multiplied by factors with the bounds of weight restrictions converted. */
function runOptions(options: Options, factors?: Factors): Result {
  const rows: Rows = Object.fromEntries(Object.entries(DATA).map(([dmu, row]) => [dmu, { ...row }]));
  if (options.CATEGORICAL_CATEGORY) Object.values(rows).forEach((row, count) => (row.level = 1 + (count % 3)));
  if (options.missing) {
    rows.D02!.I1 = null;
    rows.D05!.I1 = null;
    rows.D07!.I2 = null;
    rows.D07!.O1 = null;
    rows.D09!.O2 = null;
  }
  return factors ? run(times(rows, factors), convert(options, factors)) : run(rows, options);
}

/** The weighted inputs and the weighted outputs of a DMU. */
function weightedSums(result: Result, dmu: string): [number, number] {
  const d = dmuOf(result.model, dmu);
  const sum = (categories: string[], weights: Record<string, number>) => categories.reduce((a, c) => a + weights[c]! * (result.rows[dmu]![c] ?? 0), 0);
  return [sum(INPUTS, d.inputDuals!), sum(OUTPUTS, d.outputDuals!)];
}

/** Whether weighted outputs over weighted inputs are the score. */
const hasScoreFromWeights = (options: Options) =>
  options.MODEL_TYPE !== 'SBM' &&
  options.RETURN_TO_SCALE === 'CRS' &&
  !options.NON_DISCRETIONARY_CATEGORIES &&
  !options.ABS_WEIGHT_RESTRICTIONS &&
  !options.VIRTUAL_WEIGHT_RESTRICTIONS &&
  !options.PRICE_RATIO_RESTRICTIONS;

describe('results are in the units of the data', () => {
  const names = Object.keys(OPTIONS);
  const withPriceRatios = names.filter((name) => OPTIONS[name]!.PRICE_RATIO_RESTRICTIONS);
  test.each([
    ...names.map((name) => [name, FACTORS] as const),
    ...withPriceRatios.map((name) => [name, { I1: 1e12, I2: 1e-8, O1: 1, O2: 1 }] as const),
    ...withPriceRatios.map((name) => [name, { I1: 1e-8, I2: 1e11, O1: 1, O2: 1 }] as const),
  ])('the units do not matter: %s, data times %o', (name, factors) => {
    const options = OPTIONS[name]!;
    const plain = runOptions(options);
    const changed = runOptions(options, factors);
    expect(Object.values(plain.status)).toContain('optimal');
    expect(changed.status).toEqual(plain.status);
    for (const dmu of DMUS) {
      const score = plain.scores[dmu]!;
      expectNear(changed.scores[dmu]!, score, 1e-9, dmu);
      if (score !== null && hasScoreFromWeights(options)) {
        // weights are in the user's units: they still price the DMU's data correctly
        const [weightedInput, weightedOutput] = weightedSums(changed, dmu);
        expectNear(weightedOutput / weightedInput, score, 1e-7, dmu);
      }
    }
    if (options.PEEL_THE_ONION) {
      const ranks = plain.model.dmus.map((d) => d.onionRank as number);
      expect(Math.max(...ranks)).toBeGreaterThan(1);
      expect(changed.model.dmus.map((d) => d.onionRank)).toEqual(ranks);
    }
  });

  test.each([
    ['env', 'input'],
    ['env', 'output'],
    ['multi', 'input'],
    ['multi', 'output'],
  ])('restricted weights (%s, %s)', (form, orientation) => {
    const options = { DEA_FORM: form, ORIENTATION: orientation, ABS_WEIGHT_RESTRICTIONS: 'I1 >= 0.004; O2 <= 0.012', PRICE_RATIO_RESTRICTIONS: 'O1/O2 >= 0.8' };
    const optimal = runOptions(options, FACTORS).model.dmus.filter((d) => d.status === 'optimal');
    expect(optimal.length).toBeGreaterThan(0);
    for (const d of optimal) {
      // back to the units of DATA
      const weight = (c: string) => ({ ...d.inputDuals, ...d.outputDuals })[c]! * FACTORS[c]!;
      expect(weight('I1')).toBeGreaterThanOrEqual(0.004 - 1e-9);
      expect(weight('O2')).toBeLessThanOrEqual(0.012 + 1e-9);
      expect(weight('O1')).toBeGreaterThanOrEqual(0.8 * weight('O2') - 1e-9);
    }
  });

  test.each(['SBM CRS non', 'SBM CRS non dummy values'])('weights of %s', (name) => {
    const result = runOptions(OPTIONS[name]!, FACTORS);
    for (const dmu of DMUS) {
      const [weightedInput, weightedOutput] = weightedSums(result, dmu);
      expectNear(1 - weightedInput + weightedOutput, result.scores[dmu]!, 1e-7, dmu);
    }
  });

  test.each([
    [FACTORS, 'input'],
    [FACTORS, 'output'],
    [{ I1: 0.5, I2: 1e-4, O1: 1e-3, O2: 1e-6 }, 'input'],
    [{ I1: 0.5, I2: 1e-4, O1: 1e-3, O2: 1e-6 }, 'output'],
  ])('the multiplier tolerance, on data times %o (%s)', (factors, orientation) => {
    const options = { DEA_FORM: 'multi', ORIENTATION: orientation };
    const rows = times(DATA, factors);
    const result = run(rows, { ...options, MULTIPLIER_MODEL_TOLERANCE: '0.001' });
    // the same as a restriction on each weight
    const restricted = run(rows, { ...options, ABS_WEIGHT_RESTRICTIONS: CATEGORIES.map((c) => `${c} >= 0.001`).join('; ') });
    expect(result.status).toEqual(restricted.status);
    for (const dmu of DMUS) expectNear(result.scores[dmu]!, restricted.scores[dmu]!, 1e-9, dmu);
    // with FACTORS, no DMU can meet it: 0.001 of I1 alone costs too much
    const optimal = result.model.dmus.filter((d) => d.status === 'optimal');
    expect(optimal.length > 0).toBe(factors !== FACTORS);
    for (const d of optimal) {
      expect(Math.min(...Object.values({ ...d.inputDuals, ...d.outputDuals }))).toBeGreaterThanOrEqual(0.001 - 1e-9);
    }
  });

  test('the simple radial models', () => {
    const values = DMUS.map((dmu) => CATEGORIES.map((c) => DATA[dmu]![c]! * FACTORS[c]!));
    const data: DeaData = { dmus: DMUS, categories: CATEGORIES, values };
    for (const orientation of ['input', 'output'] as const) {
      for (const returnsToScale of ['CRS', 'VRS'] as const) {
        const spec = { orientation, returnsToScale, inputs: INPUTS, outputs: OUTPUTS };
        for (const solve of [solveEnvelopment, solveMultiplier]) expect(checkRadialResult(data, solve(highs, data, spec))).toEqual([]);
      }
    }
  });
});

/**
 * Independent LP: the largest sum of slacks of DATA multiplied by factors, for
 * a radial input-oriented score of theta, within the same 1e-7 as in the
 * second phase. It is solved on DATA itself, each slack counted as often as
 * its factor says.
 */
function largestTotalSlack(dmu: string, theta: number, rts: string, factors: Factors): number {
  const lp = new LpProblem(highs, 'slacks', 'maximize');
  try {
    const lambdas = lp.addVariables('lambda', DMUS, 0, null);
    const slacks = lp.addVariables('slack', CATEGORIES, 0, null);
    const score = lp.addVariable('score', theta - 1e-7, theta + 1e-7);
    const largest = Math.max(...Object.values(factors));
    lp.setObjective(CATEGORIES.map((c) => [slacks.get(c)!, factors[c]! / largest] as const));
    for (const c of CATEGORIES) {
      const total = DMUS.map((other) => [lambdas.get(other)!, DATA[other]![c]!] as const);
      if (INPUTS.includes(c)) lp.addConstraint(c, [...total, [slacks.get(c)!, 1], [score, -DATA[dmu]![c]!]], 'EQ', 0);
      else lp.addConstraint(c, [...total, [slacks.get(c)!, -1]], 'EQ', DATA[dmu]![c]!);
    }
    if (rts === 'VRS') lp.addConstraint('convexity', DMUS.map((other) => [lambdas.get(other)!, 1] as const), 'EQ', 1);
    expect(lp.solve()).toBe('optimal');
    return lp.objectiveValue()! * largest;
  } finally {
    lp.dispose();
  }
}

/** The peers of a DMU in the second phase, with their lambdas. */
const secondPeers = (result: Result, dmu: string) => dmuOf(result.second!, dmu).lambdas!;

describe('two phase', () => {
  const factorSets: Factors[] = [
    { I1: 1, I2: 1, O1: 1, O2: 1 },
    { I1: 1e9, I2: 1e9, O1: 1e9, O2: 1e9 },
    FACTORS,
    { I1: 1, I2: 1, O1: 1e9, O2: 1 },
    { I1: 100, I2: 1, O1: 1, O2: 1 },
    { I1: 1, I2: 100, O1: 1, O2: 1 },
    { I1: 1, I2: 1, O1: 100, O2: 1 },
    { I1: 1, I2: 1, O1: 1, O2: 100 },
  ];
  test.each(factorSets.flatMap((factors) => ['CRS', 'VRS'].map((rts) => [factors, rts] as const)))(
    "maximises the slacks in the user's units: data times %o (%s)",
    (factors, rts) => {
      const result = runOptions({ MAXIMIZE_SLACKS: 'yes', RETURN_TO_SCALE: rts }, factors);
      const size = Math.max(...Object.values(factors)) * 100;
      for (const dmu of DMUS) {
        expect(dmuOf(result.second!, dmu).status).toBe('optimal');
        const theta = result.scores[dmu]!;
        let total = 0;
        for (const c of CATEGORIES) {
          const target = Object.entries(secondPeers(result, dmu)).reduce((a, [peer, value]) => a + value * result.rows[peer]![c]!, 0);
          const value = result.rows[dmu]![c]!;
          total += INPUTS.includes(c) ? theta * value - target : target - value;
        }
        expectNear(total / size, largestTotalSlack(dmu, theta, rts, factors) / size, 1e-6, dmu);
      }
    },
  );

  test.each([
    [1, 'B'],
    [1e6, 'A'],
  ])("counts slacks in the user's units (O1 times %s)", (factor, peer) => {
    // C can gain 8 of O1 with A as its peer, or 20 of O2 with B. O1 has the
    // larger slack as a share of its scale, O2 in the user's units, until O1
    // is given in smaller units
    const rows = { A: { I1: 1, O1: 9 * factor, O2: 100 }, B: { I1: 1, O1: factor, O2: 120 }, C: { I1: 1, O1: factor, O2: 100 } };
    const result = run(rows, { MAXIMIZE_SLACKS: 'yes', RETURN_TO_SCALE: 'VRS' }, ['I1']);
    expectNear(result.scores.C!, 1, 1e-6);
    expect(secondPeers(result, 'C')).toEqual({ [peer]: expect.closeTo(1, 6) });
  });

  test.each([
    ['CRS', 'input'],
    ['CRS', 'output'],
    ['VRS', 'input'],
    ['VRS', 'output'],
  ])('finds a slack in a very small column (%s, %s)', (rts, orientation) => {
    // the only slack of B is 2 of I2, next to outputs of 1e11
    const rows = { A: { I1: 1, I2: 1, O1: 1e11 }, B: { I1: 1, I2: 3, O1: 1e11 }, C: { I1: 2, I2: 2, O1: 1.5e11 } };
    const result = run(rows, { MAXIMIZE_SLACKS: 'yes', RETURN_TO_SCALE: rts, ORIENTATION: orientation }, INPUTS, ['O1']);
    expectNear(result.scores.B!, 1, 1e-6);
    expect(secondPeers(result, 'B')).toEqual({ A: expect.closeTo(1, 6) });
  });

  test.each([
    [1e7, [0.002, 0.005, 0.01, 0.03, 0.05]],
    [1e6, [1e-5, 3e-5, 1e-4, 3e-4, 1e-3]],
  ])('finds small slacks in a small column (outputs up to %s)', (largestOutput, gaps) => {
    // each E is one of the D with a little more of I2, so if it has score 1,
    // its second phase must find that slack and not leave E its own peer
    let dominated = 0;
    for (const { dmus, more } of SMALL_SLACKS) {
      const rows: Rows = {};
      dmus.forEach(([x1, x2, y], d) => (rows[`D${d}`] = { I1: x1, I2: x2, O1: (y * largestOutput) / 100 }));
      more.forEach((gap, d) => (rows[`E${d}`] = { ...rows[`D${d}`]!, I2: dmus[d]![1] * (1 + gaps[gap]!) }));
      const result = run(rows, { MAXIMIZE_SLACKS: 'yes', RETURN_TO_SCALE: 'VRS' }, INPUTS, ['O1']);
      for (const { name, status } of result.second!.dmus) {
        expect(status, name).toBe('optimal');
        if (name.startsWith('E') && Math.abs(result.scores[name]! - 1) <= 1e-9) {
          dominated++;
          expectNear(secondPeers(result, name)[name] ?? 0, 0, 1e-6, name);
        }
      }
    }
    expect(dominated).toBeGreaterThan(0);
  });
});

// --- DMUs of very different sizes ---------------------------------------------

/** I1, I2, O1 and O2 of each DMU. The scores were checked in exact fractions. */
const SIZES: Record<string, Record<string, number>> = Object.fromEntries(
  Object.entries({
    D0: [470669000, 1384320000, 415296000, 1190510000],
    D1: [124.844, 139.751, 52.1738, 68.9439],
    D2: [546.62, 1661.72, 918.321, 1049.51],
    D3: [768.007, 3040.03, 928.008, 3040.03],
    D4: [99.4569, 92.0348, 95.0036, 138.052],
    D5: [103.335, 107.414, 70.703, 92.4578],
  }).map(([dmu, row]) => [dmu, Object.fromEntries(CATEGORIES.map((c, k) => [c, row[k]!]))]),
);
const SIZES_OPTIONS = { RETURN_TO_SCALE: 'VRS', ORIENTATION: 'output' };

/** Data with the given rows. null is a missing value, coded by a dummy value of 1000. */
function dataOf(rows: Rows): DeaData {
  const dmus = Object.keys(rows);
  const categories = Object.keys(rows[dmus[0]!]!);
  const missing = dmus.flatMap((dmu, d) => categories.filter((c) => rows[dmu]![c] === null).map((c): [number, string] => [d, c]));
  return { dmus, categories, values: dmus.map((dmu) => categories.map((c) => rows[dmu]![c] ?? 1000)), missing };
}

/** One DMU for each input x, with output y: 1 unless outputs are given. */
const sizedRows = (values: (number | null)[], outputs: number[] = values.map(() => 1)): Rows =>
  Object.fromEntries(values.map((x, d) => [`D${d}`, { x, y: outputs[d]! }]));

const sizesOf = (rows: Rows, categories = Object.keys(Object.values(rows)[0]!)) => dataSizes(createContext(highs, dataOf(rows)), categories);

/** The own scales of a DMU, in the order of the columns. */
function ownScales(rows: Rows, dmu: string): number[] {
  const scales = dmuScales(sizesOf(rows), Object.keys(rows).indexOf(dmu));
  return Object.keys(rows[dmu]!).map((c) => scaleOf(scales, c));
}

describe('the scales of a DMU', () => {
  test.each([
    [[1, 10000], false],
    [[1, 10001], true],
    [[-1, 10001], true],
    [[3, 5, 40000], true],
  ])('sizes differ greatly from a ratio of more than 10,000: %j', (values, differ) => {
    expect(sizesDifferGreatly(sizesOf(sizedRows(values)))).toBe(differ);
  });

  test.each([0, null, 1e-310, 1e-16, 1e-10])('zeros, gaps and values close to 0 do not count: %s', (value) => {
    expect(sizesDifferGreatly(sizesOf(sizedRows([value, 3, 5])))).toBe(false);
  });

  test.each([
    [0.99e14, true],
    [1.01e14, false],
  ])('a value counts above 1e-14 of the largest, here %s', (largest, differ) => {
    // a DMU that is small in every column: next to the largest value, 1 is the only other size
    expect(sizesDifferGreatly(sizesOf(sizedRows([1, largest], [1, largest])))).toBe(differ);
  });

  test.each([
    [4e-10, false, 0.5],
    [6e-10, true, 2 ** -31],
  ])("a value counts above 1e-9 of the DMU's size: %s", (value, differ, scale) => {
    // the DMU's size is half of the largest one, so its x counts above 5e-10
    const rows = sizedRows([value, 1], [0.5, 1]);
    expect(sizesDifferGreatly(sizesOf(rows))).toBe(differ);
    expect(ownScales(rows, 'D0')).toEqual([scale, 0.5]);
  });

  test('sizes are those of all DMUs, and only of inputs and outputs', () => {
    const rows = { D0: { x: 1, y: 1, level: 1 }, D1: { x: 2, y: 1, level: 100000 } };
    expect(sizesDifferGreatly(sizesOf(rows, ['x', 'y']))).toBe(false);
    expect(sizesDifferGreatly(sizesOf(rows))).toBe(true);
    // D2 is out of play, as when peeling: its size still counts, so each LP is created for its DMU
    const created = vi.spyOn(highs, 'createModel');
    for (const [largest, lps] of [[3, 1], [100000, 2]] as const) {
      created.mockClear();
      runModel(createContext(highs, dataOf(sizedRows([1, 2, largest]))), { ...sizesSpec('env'), inputs: ['x'], outputs: ['y'] }, [0, 1]);
      expect(created).toHaveBeenCalledTimes(lps);
    }
  });

  test("a DMU's own scales", () => {
    const rows: Rows = {
      A: { x1: 3, x2: 0, x3: null, x4: 1e-310, y: 5 },
      B: { x1: 1e6, x2: 60, x3: 500, x4: 9, y: 1000 },
      C: { x1: 0, x2: 0, x3: 0, x4: 0, y: 0 },
    };
    const columns = [2 ** 20, 64, 512, 8, 1024];
    const categories = Object.keys(rows.A!);
    expect([...columnScales(createContext(highs, dataOf(rows)), categories).values()]).toEqual(columns);
    // A's relative size is 5 / 1000, so x2, x3 and x4 count as 0.3, 2.5 and 0.045
    expect(ownScales(rows, 'A')).toEqual([4, 0.25, 2, 0.0625, 4]);
    // a DMU without any value that counts has relative size 1. The scale of
    // x1 is at most 3 * 2 ** 26, which is more than 1e6
    expect(ownScales(rows, 'C')).toEqual(columns);
    expect(scaleOf(dmuScales(sizesOf(rows), 0), 'other')).toBe(1);
  });

  test.each([
    [0.9e-9, false],
    [1.1e-9, true],
  ])('a value above 1e-9 always counts: %s', (value, differ) => {
    // HiGHS would keep it without any scaling
    expect(sizesDifferGreatly(sizesOf(sizedRows([value, 10, 20])))).toBe(differ);
  });

  test('own scales are limited by the smallest value', () => {
    // so that the smallest value stays above 1e-9, which HiGHS takes as 0
    const rows = { A: { x: 1, y: 1 }, B: { x: 3e7, y: 3e7 }, C: { x: 1e13, y: 1e13 }, D: { x: 0, y: 1e13 } };
    expect(Object.keys(rows).map((dmu) => ownScales(rows, dmu)[0])).toEqual([1, 2 ** 25, 2 ** 26, 2 ** 26]);
  });

  test('a column without values keeps the scale 1', () => {
    const rows = { A: { x: 1, y: 0 }, B: { x: 1e6, y: 0 } };
    expect(sizesDifferGreatly(sizesOf(rows))).toBe(true);
    expect(ownScales(rows, 'A')).toEqual([1, 1]);
    expect(ownScales(rows, 'B')).toEqual([2 ** 20, 1]);
  });
});

/** Multiplies the inputs and outputs of the DMUs by 1, 10, ..., 100000, 1, 10, ... With constant returns to scale this changes no score. */
function withSizes(rows: Rows): Rows {
  return Object.fromEntries(
    Object.entries(rows).map(([dmu, row], count) => [
      dmu,
      Object.fromEntries(Object.entries(row).map(([c, value]) => [c, value === null || c === 'level' ? value : value * 10 ** (count % 6)])),
    ]),
  );
}

describe('DMUs of very different sizes', () => {
  test.each(['env', 'multi'])('scores (%s)', (form) => {
    // by column alone, D5 gets 0.685970 in the envelopment form
    const expected = { D0: 1, D1: 0.4346684, D2: 1, D3: 1, D4: 1, D5: 0.6921897 };
    const { scores } = run(SIZES, { ...SIZES_OPTIONS, DEA_FORM: form });
    for (const [dmu, score] of Object.entries(expected)) expectNear(scores[dmu]!, score, 1e-6, dmu);
  });

  // from ratios of about 1e9 on, the values of A to D were taken as 0
  const oneLarge: [string, string, number[]][] = [
    ['env', 'CRS', [0.9, 0.45, 1, 0.48, 0.6]],
    ['multi', 'CRS', [0.9, 0.45, 1, 0.48, 0.6]],
    // A and C are on the frontier, B and D are compared with A alone and with
    // the middle of A and C. Z has the largest output
    ['env', 'VRS', [1, 0.5, 1, 0.5, 1]],
    ['multi', 'VRS', [1, 0.5, 1, 0.5, 1]],
  ];
  test.each(oneLarge.flatMap((c) => [1e6, 1e8, 3e9, 1e10, 1e11, 1e12].map((size) => [...c, size] as const)))(
    'one DMU that is far larger (%s, %s, scores %j, size %s)',
    (form, rts, expected, size) => {
      const rows = { A: { I: 2, O: 3 }, B: { I: 4, O: 3 }, C: { I: 3, O: 5 }, D: { I: 5, O: 4 }, Z: { I: size, O: size } };
      const { scores } = run(rows, { DEA_FORM: form, RETURN_TO_SCALE: rts }, ['I'], ['O']);
      Object.keys(rows).forEach((dmu, d) => expectNear(scores[dmu]!, expected[d]!, 1e-6, dmu));
    },
  );

  const oneLargeValue: [number[][], number[]][] = [
    [[[10, 2, 10], [20, 1, 10], [15, 2e10, 10]], [1, 1, 2 / 3]],
    [[[4, 2, 3], [5, 3, 5], [2, 6, 4], [7, 2, 6], [9e9, 4, 5]], [11 / 14, 1, 1, 1, 5 / 12]],
    [[[4, 2, 3], [5, 3, 5], [2, 6, 4], [7, 2, 6], [1e12, 4, 5]], [11 / 14, 1, 1, 1, 5 / 12]],
  ];
  test.each(oneLargeValue.flatMap((c) => ['env', 'multi'].flatMap((form) => ['input', 'output'].map((orientation) => [...c, form, orientation] as const))))(
    'one value that is far larger: %j, scores %j (%s, %s)',
    (values, expected, form, orientation) => {
      // the other values of its column must still count
      const rows = Object.fromEntries(values.map(([I1, I2, O], d) => [`D${d}`, { I1: I1!, I2: I2!, O: O! }]));
      const { scores } = run(rows, { DEA_FORM: form, ORIENTATION: orientation }, INPUTS, ['O']);
      expected.forEach((score, d) => expectNear(scores[`D${d}`]!, score, 1e-6, `D${d}`));
    },
  );

  test.each([null, 9e6, 3e7, 9e8].flatMap((size) => [[null, 10, size], [5, 0, size]] as const))(
    'two phase with K = %s, P = %s and a DMU of size %s',
    (ownK, ownP, size) => {
      // A gains 1000 of J with B as its peer, or 30 of O with C
      const rows: Rows = {
        A: { I: 10, J: 3000, K: ownK, O: 10, P: ownP },
        B: { I: 10, J: 2000, K: 5, O: 10, P: 10 },
        C: { I: 10, J: 3000, K: 5, O: 40, P: 10 },
      };
      if (size !== null) rows.Z = { I: size, J: size, K: size, O: size, P: size };
      const result = run(rows, { missing: 'yes', MAXIMIZE_SLACKS: 'yes', RETURN_TO_SCALE: 'VRS' }, ['I', 'J', 'K'], ['O', 'P']);
      expect(secondPeers(result, 'A')).toEqual({ B: expect.closeTo(1, 6) });
    },
  );

  test('two phase ignores the scale of a missing category', () => {
    // K is far larger than the other columns, but no DMU's size differs
    // greatly. A has no value for it, so it does not change A's second phase
    const rows: Rows = { A: { I: 10, J: 3000, K: null, O: 10 }, B: { I: 10, J: 2000, K: 5e11, O: 10 }, C: { I: 10, J: 3000, K: 5e11, O: 40 } };
    expect(sizesDifferGreatly(sizesOf(rows))).toBe(false);
    const result = run(rows, { missing: 'yes', MAXIMIZE_SLACKS: 'yes', RETURN_TO_SCALE: 'VRS' }, ['I', 'J', 'K'], ['O']);
    expect(secondPeers(result, 'A')).toEqual({ B: expect.closeTo(1, 6) });
  });

  // the score, or else the status, of each DMU by column alone, before DMUs
  // had scales of their own: CRS and NDRS, then VRS and NIRS
  type Expected = (number | string)[];
  const closeToZero: [string, string, Expected | null, Expected][] = [
    ['env', 'input', [0, 0, 0], [0.5, 0, 1]],
    ['env', 'output', ['unbounded', 'unbounded', 'unbounded'], [0.75, 1, 1]],
    ['multi', 'input', [0, 'infeasible', 0], [0.5, 'infeasible', 1]],
    ['multi', 'output', ['infeasible', 'infeasible', 'infeasible'], [0.75, 1, 1]],
    ['SBM', 'input', [0, 1, 0], [0.5, 1, 1]],
    ['SBM', 'output', ['unbounded', 'unbounded', 'unbounded'], [0.75, 1, 1]],
    ['SBM', 'non', null, [0.5, 1, 1]],
  ];
  test.each(closeToZero.flatMap((c) => [1e-310, 1e-16, 1e-11].map((value) => [...c, value] as const)))(
    'a value close to 0 does not stop the run (%s, %s, %j, %j, %s)',
    (form, orientation, constant, variable, value) => {
      const rows = { A: { I: 2, O: 3 }, B: { I: value, O: 2 }, C: { I: 3, O: 5 } };
      expect(sizesDifferGreatly(sizesOf(rows))).toBe(false);
      const options = { ORIENTATION: orientation, [form === 'SBM' ? 'MODEL_TYPE' : 'DEA_FORM']: form };
      for (const rts of ['CRS', 'NDRS', 'VRS', 'NIRS']) {
        const { status, scores } = run(rows, { ...options, RETURN_TO_SCALE: rts }, ['I'], ['O']);
        // non-oriented SBM: the score of a DMU can tend to 0 without a solution that has it
        const constantScores = constant ?? [rts === 'CRS' ? 0 : 'unbounded', 'unbounded', 'unbounded'];
        const expected = rts === 'CRS' || rts === 'NDRS' ? constantScores : variable;
        Object.keys(rows).forEach((dmu, d) => {
          const want = expected[d]!;
          if (typeof want === 'number') expectNear(scores[dmu]!, want, 1e-9, `${rts} ${dmu}`);
          else expect(status[dmu], `${rts} ${dmu}`).toBe(want);
        });
      }
    },
  );

  const oriented = ['CRS', 'VRS'].flatMap((rts) => ['input', 'output'].map((orientation) => [rts, orientation] as const));

  test.each(oriented)("targets are in the user's units (%s, %s)", (rts, orientation) => {
    const options = { MAXIMIZE_SLACKS: 'yes', RETURN_TO_SCALE: rts, ORIENTATION: orientation };
    const result = run(SIZES, options);
    for (const dmu of Object.keys(SIZES)) {
      expect(dmuOf(result.second!, dmu).status).toBe('optimal');
      const score = result.scores[dmu]!;
      const lambdas = Object.entries(secondPeers(result, dmu));
      const targets = Object.fromEntries(CATEGORIES.map((c) => [c, lambdas.reduce((a, [peer, value]) => a + value * SIZES[peer]![c]!, 0)]));
      for (const c of CATEGORIES) {
        const value = SIZES[dmu]![c]!;
        const slack = INPUTS.includes(c)
          ? value * (orientation === 'input' ? score : 1) - targets[c]!
          : targets[c]! - value / (orientation === 'output' ? score : 1);
        expect(slack, `${dmu} ${c}`).toBeGreaterThanOrEqual(-1e-6 * value);
      }
      if (rts === 'VRS') expectNear(lambdas.reduce((a, [, value]) => a + value, 0), 1, 1e-6, dmu);
      // the targets are efficient: no slack is left
      expectNear(run({ ...SIZES, target: targets }, options).scores.target!, 1, 1e-6, dmu);
    }
  });

  test.each(oriented.flatMap((c) => ['env', 'multi'].map((form) => [...c, form] as const)))(
    "weights are in the user's units (%s, %s, %s)",
    (rts, orientation, form) => {
      const result = run(SIZES, { DEA_FORM: form, RETURN_TO_SCALE: rts, ORIENTATION: orientation });
      for (const dmu of Object.keys(SIZES)) {
        const [weightedInput, weightedOutput] = weightedSums(result, dmu);
        // the side of the orientation is 1; with the dual of the sum of
        // lambdas, the other gives the score
        const input = orientation === 'input';
        const [one, value] = input ? [weightedInput, weightedOutput] : [weightedOutput, weightedInput];
        const expected = input ? result.scores[dmu]! : 1 / result.scores[dmu]!;
        const tolerance = 1e-6 * Math.max(1, expected);
        expectNear(one, 1, 1e-6, dmu);
        if (rts === 'VRS') {
          const dual = dmuOf(result.model, dmu).vrsDual!;
          expect(Math.min(Math.abs(value + dual - expected), Math.abs(value - dual - expected)), dmu).toBeLessThanOrEqual(tolerance);
        } else expectNear(value, expected, 1e-6 * expected, dmu);
      }
    },
  );

  // every option whose scores do not depend on the DMUs' sizes, among them
  // peel the onion and the categorical variable
  test.each(Object.keys(OPTIONS).filter((name) => OPTIONS[name]!.RETURN_TO_SCALE === 'CRS' && !OPTIONS[name]!.ABS_WEIGHT_RESTRICTIONS))(
    "the DMUs' sizes do not matter: %s",
    (name) => {
      const options = OPTIONS[name]!;
      const plain = runOptions(options);
      const rows = withSizes(plain.rows);
      expect(sizesDifferGreatly(sizesOf(rows, CATEGORIES))).toBe(true);
      const changed = run(rows, options);
      expect(changed.status).toEqual(plain.status);
      expect(Object.values(plain.status)).toContain('optimal');
      for (const dmu of DMUS) expectNear(changed.scores[dmu]!, plain.scores[dmu]!, 1e-9, dmu);
      expect(changed.second?.dmus.map((d) => d.status)).toEqual(plain.second?.dmus.map((d) => d.status));
      if (options.PEEL_THE_ONION) {
        const ranks = plain.model.dmus.map((d) => d.onionRank as number);
        expect(Math.max(...ranks)).toBeGreaterThan(1);
        expect(changed.model.dmus.map((d) => d.onionRank)).toEqual(ranks);
      }
    },
  );

  test.each(['input', 'output'])('absolute restrictions (%s)', (orientation) => {
    const options = { ORIENTATION: orientation, RETURN_TO_SCALE: 'VRS', ABS_WEIGHT_RESTRICTIONS: 'I1 >= 0.0001; O2 <= 0.005' };
    const [envelopment, multiplier] = ['env', 'multi'].map((form) => run(SIZES, { ...options, DEA_FORM: form })) as [Result, Result];
    for (const dmu of Object.keys(SIZES)) expectNear(envelopment.scores[dmu]!, multiplier.scores[dmu]!, 1e-6, dmu);
    const optimal = [envelopment, multiplier].flatMap((result) => result.model.dmus.filter((d) => d.status === 'optimal'));
    expect(optimal.length).toBeGreaterThan(0);
    for (const d of optimal) {
      expect(d.inputDuals!.I1).toBeGreaterThanOrEqual(0.0001 - 1e-9);
      expect(d.outputDuals!.O2).toBeLessThanOrEqual(0.005 + 1e-9);
    }
  });

  test.each(['env', 'multi'])('super efficiency of a last DMU (%s)', (form) => {
    // level 1 has one DMU, which is solved without an LP
    const rows = { A: { I: 1, O: 1, level: 1 }, B: { I: 20000, O: 40000, level: 2 }, C: { I: 10, O: 5, level: 2 } };
    const { scores } = run(rows, { DEA_FORM: form, USE_SUPER_EFFICIENCY: 'yes', CATEGORICAL_CATEGORY: 'level' }, ['I'], ['O']);
    expectNear(scores.A!, 1, 1e-6);
    expectNear(scores.B!, 2, 1e-6);
    expectNear(scores.C!, 0.25, 1e-6);
  });
});

/** The specification of a VRS, output-oriented model of SIZES. */
function sizesSpec(form: 'env' | 'multi'): ModelSpec {
  return {
    form, orientation: 'output', rts: 'VRS', inputs: INPUTS, outputs: OUTPUTS,
    nonDiscretionary: new Set(), weaklyDisposable: new Set(), absBounds: [], virtualBounds: [], priceRatioBounds: [],
    superEfficiency: false, twoPhase: false, categorical: null, tolerance: 0,
  };
}

describe('an LP for each DMU', () => {
  test.each(['env', 'multi'] as const)('is created for its DMU (%s)', (form) => {
    // not for another DMU first, so the update for the DMU changes no value
    const changes: string[] = [];
    const watch = (method: 'setCoefficient' | 'setObjectiveCoefficient' | 'setRhs', before: (lp: LpProblem, args: unknown[]) => number | undefined) => {
      const original = LpProblem.prototype[method] as (...args: unknown[]) => void;
      return vi.spyOn(LpProblem.prototype, method).mockImplementation(function (this: LpProblem, ...args: unknown[]) {
        const old = before(this, args);
        const value = args.at(-1) as number;
        if (old !== undefined && old !== value) changes.push(`${method}: ${old} to ${value}`);
        original.apply(this, args);
      });
    };
    const watched = [
      watch('setCoefficient', (_, [row, variable]) => (row as Constraint).entries.get((variable as Variable).id)),
      watch('setObjectiveCoefficient', (lp, [variable]) => lp.objective.get((variable as Variable).id)),
      watch('setRhs', (_, [row]) => (row as Constraint).rhs),
    ];
    const spec: ModelSpec = {
      ...sizesSpec(form),
      nonDiscretionary: new Set(['O2']),
      virtualBounds: [{ key: { kind: 'category', category: 'I1' }, lower: null, upper: 0.9 }],
    };
    const ctx = createContext(highs, dataOf(SIZES));
    runModel(ctx, spec, ctx.codeOrder);
    for (const method of watched.slice(form === 'env' ? 2 : 1)) expect(method).toHaveBeenCalled();
    expect(changes).toEqual([]);
  });

  test('ordinary data has one LP', () => {
    const created = vi.spyOn(highs, 'createModel');
    run(DATA, {});
    expect(created).toHaveBeenCalledTimes(1);
    created.mockClear();
    run(withSizes(DATA), {});
    expect(created).toHaveBeenCalledTimes(DMUS.length);
  });

  const levels: Rows = Object.fromEntries(Object.entries(SIZES).map(([dmu, row], count) => [dmu, { ...row, level: 1 + (count % 2) }]));
  const kinds: Record<string, Options> = {
    plain: {},
    multiplier: { DEA_FORM: 'multi' },
    'two phase': { MAXIMIZE_SLACKS: 'yes' },
    'super efficiency': { USE_SUPER_EFFICIENCY: 'yes' },
    categorical: { CATEGORICAL_CATEGORY: 'level' },
    SBM: { MODEL_TYPE: 'SBM' },
  };
  test.each(Object.keys(kinds))('progress, cancelling and errors, with every HiGHS model disposed (%s)', (kind) => {
    const created = vi.spyOn(highs, 'createModel');
    const allDisposed = () => {
      expect(created.mock.results.length).toBeGreaterThan(0);
      for (const { value } of created.mock.results) expect(value.disposed).toBe(true);
      created.mockClear();
    };
    const runWith = (control: RunOptions['control']) => run(levels, { ...SIZES_OPTIONS, ...kinds[kind] }, INPUTS, OUTPUTS, { control });
    let solved = 0;
    const onDmuSolved = () => void solved++;
    runWith({ onDmuSolved });
    expect(solved).toBe(Object.keys(SIZES).length);
    allDisposed();

    // stops before the third DMU
    solved = 0;
    expect(() => runWith({ onDmuSolved, shouldStop: () => solved === 2 })).toThrow('Run cancelled');
    expect(solved).toBe(2);
    allDisposed();

    solved = 0;
    expect(() =>
      runWith({
        onDmuSolved: () => {
          if (++solved === 2) throw new Error('stopped');
        },
      }),
    ).toThrow('stopped');
    expect(solved).toBe(2);
    allDisposed();

    // an error while a DMU's LP is in use, after the first DMU
    solved = 0;
    const objectiveValue = LpProblem.prototype.objectiveValue;
    vi.spyOn(LpProblem.prototype, 'objectiveValue').mockImplementation(function (this: LpProblem) {
      if (solved === 0) return objectiveValue.call(this);
      expect(created.mock.results.at(-1)!.value.disposed).toBe(false);
      throw new Error('failed');
    });
    expect(() => runWith({ onDmuSolved })).toThrow('failed');
    expect(solved).toBe(1);
    allDisposed();
  });
});

// --- price ratios of columns in very different units ---------------------------

describe('the number that a price ratio restriction is multiplied by', () => {
  test.each([
    [0, 0], [1, 0], [2 ** 20, 0], [2 ** -20, 0], [-(2 ** 20), 0], [2 ** 21, -1], [-(2 ** 21), -1], [1.4 * 2 ** 21, -1],
    [1.5 * 2 ** 21, -2], [2 ** 49, -29], [1.4 * 2 ** 49, -29], [2 ** -21, 20], [-(2 ** -21), 20], [2 ** -49, 20],
  ])('for a bound of %s it is 2 ** %s', (bound, exponent) => {
    expect(ratioMultiplier(bound)).toBe(2 ** exponent);
  });

  test.each([1.5 * 2 ** 49, 2 ** 50, -(2 ** 50), 2 ** 70, Infinity, 0.99 * 2 ** -49, -(2 ** -50), 2 ** -70])('a bound of %s is beyond the limit', (bound) => {
    expect(ratioMultiplier(bound)).toBeNull();
  });
});

describe('price ratios of columns in very different units', () => {
  type Units = readonly [number, number];
  /** The scores without restrictions, with A alone and with B alone. */
  const FREE = [11 / 14, 1, 1, 1];
  const ONLY_A = [3 / 8, 1 / 2, 1, 3 / 7];
  const ONLY_B = [1 / 2, 5 / 9, 2 / 9, 1];
  // The scales of A and B are 8 times their units. So with units that are
  // powers of 2, a bound of 1 becomes the first unit divided by the second
  // one. The units are so far apart that this bound makes one of the inputs
  // worthless or has no effect
  const FAR: Units = [2 ** 24, 2 ** -25]; // just inside the limit
  const FAR_REVERSED: Units = [FAR[1], FAR[0]];
  const TOO_FAR: Units = [2 ** 25, 2 ** -25]; // just outside
  const TOO_FAR_REVERSED: Units = [TOO_FAR[1], TOO_FAR[0]];

  const FORMS = ['env', 'multi'].flatMap((form) => ['input', 'output'].map((orientation) => [form, orientation] as const));
  const inEachForm = <T extends readonly unknown[]>(cases: readonly T[]) => cases.flatMap((c) => FORMS.map((f) => [...f, ...c] as const));

  function ratioRows([aUnit, bUnit]: Units, extra: [number | null, number | null, number][] = []): Rows {
    const values: [number | null, number | null, number][] = [[4, 2, 3], [5, 3, 5], ...extra, [2, 6, 4], [7, 2, 6]];
    return Object.fromEntries(
      values.map(([a, b, O], d) => [`D${d}`, { A: a === null ? null : a * aUnit, B: b === null ? null : b * bUnit, O }]),
    );
  }
  const runRatios = (rows: Rows, restrictions: string, form: string, orientation: string, options: Options = {}, runOptions: RunOptions = {}) =>
    run(rows, { ...options, DEA_FORM: form, ORIENTATION: orientation, PRICE_RATIO_RESTRICTIONS: restrictions }, ['A', 'B'], ['O'], runOptions);
  function expectScores(result: Result, expected: readonly number[]): void {
    expect(Object.keys(result.scores)).toHaveLength(expected.length);
    expected.forEach((score, d) => expectNear(result.scores[`D${d}`]!, score, 1e-6, `D${d}`));
  }
  /** The run stops with pyDEA's message, and leaves no HiGHS model. */
  function expectStop(restriction: string, ...args: Parameters<typeof runRatios>): void {
    const created = vi.spyOn(highs, 'createModel');
    let message = '';
    try {
      runRatios(...args);
    } catch (error) {
      expect(error).toBeInstanceOf(DeaError);
      message = (error as DeaError).message;
    }
    expect(message).toBe(
      `Price ratio restriction <${restriction}> can't be used, because its bound is far too large or far too small for the values of A and B. ` +
        'Check that the bound is in the units of the data, then correct it or remove the restriction.',
    );
    for (const { value } of created.mock.results) expect(value.disposed).toBe(true);
  }

  test.each(
    inEachForm<[Units, string, number[]]>([
      [FAR, 'A/B <= 1', FREE],
      [FAR, 'A/B >= 1', ONLY_A],
      [FAR, 'A/B >= 1; A/B <= 1.2', ONLY_A],
      [FAR_REVERSED, 'A/B >= 1', FREE],
      [FAR_REVERSED, 'A/B <= 1', ONLY_B],
      [FAR_REVERSED, 'A/B >= 1; A/B <= 1.2', ONLY_B],
      [[1e9, 1e-3], 'A/B >= 5', ONLY_A],
      [[1, 1e10], 'A/B <= 5', ONLY_B],
    ]),
  )('are used inside the limit (%s, %s, units %j, %s, scores %j)', (form, orientation, units, restrictions, expected) => {
    expectScores(runRatios(ratioRows(units), restrictions, form, orientation), expected);
  });

  test.each(
    inEachForm<[Units, string]>([
      [TOO_FAR, 'A/B <= 1'],
      [TOO_FAR, 'A/B >= 1'],
      [TOO_FAR, '1 >= A/B'],
      [TOO_FAR_REVERSED, 'A/B <= 1'],
      [TOO_FAR_REVERSED, 'A/B >= 1'],
      [[1e12, 1e-4], 'A/B <= 5'],
      [[1e12, 1e-4], 'A/B >= 5'],
      [[1e-4, 1e12], 'A/B <= 5'],
      [[1e200, 1e-200], 'A/B <= 5'],
      [[1e-200, 1e200], 'A/B <= 5'],
    ]),
  )('stop the run outside the limit (%s, %s, units %j, %s)', (form, orientation, units, restriction) => {
    expectStop(restriction, ratioRows(units), restriction, form, orientation);
  });

  test.each(FORMS)('several bounds on one ratio (%s, %s)', (form, orientation) => {
    // B's weight is free in sign, and the bounds make it 0 or more
    const options = { WEAKLY_DISPOSAL_CATEGORIES: 'B' };
    expectScores(runRatios(ratioRows(FAR), 'A/B <= 1; A/B <= 0.5', form, orientation, options), FREE);
    // only the further bound is beyond the limit
    expectStop('A/B <= 2', ratioRows(FAR), 'A/B <= 2; A/B <= 1', form, orientation, options);
    expectStop('A/B >= 0.5', ratioRows(FAR_REVERSED), 'A/B >= 1; A/B >= 0.5', form, orientation, options);
  });

  test.each(
    inEachForm<[Units, Units, string, number[]]>([
      [FAR, TOO_FAR, 'A/B >= 1', ONLY_A],
      [FAR, TOO_FAR, 'A/B <= 1', FREE],
      [FAR_REVERSED, TOO_FAR_REVERSED, 'A/B <= 1', ONLY_B],
    ]),
  )('and DMUs of very different sizes (%s, %s, units %j and %j, %s, scores %j)', (form, orientation, units, tooFar, restriction, expected) => {
    // D1 is made 2 ** 17 times larger, which changes no score with CRS, but
    // gives each DMU its own scales. Its A is 2 times its B in these units,
    // and D2's is about 1/4 times, so the limit is reached earlier
    const rows = (factor: number, given: Units) => {
      const data = ratioRows(given.map((unit) => unit * (unit > 1 ? factor : 1)) as [number, number]);
      data.D1 = Object.fromEntries(Object.entries(data.D1!).map(([c, value]) => [c, value! * 2 ** 17]));
      return data;
    };
    expectScores(runRatios(rows(1 / 8, units), restriction, form, orientation), expected);
    expectStop(restriction, rows(8, tooFar), restriction, form, orientation);
  });

  test.each(['env', 'multi'])('one DMU with values too far apart (%s)', (form) => {
    // the units are the same, but D1's own scales are 2 ** 50 times apart
    const rows = ratioRows([1, 1]);
    rows.D1 = { A: 2 ** 27, B: 2 ** -23, O: 3 };
    // D0 and D3 are solved first (pyDEA's code order). Their HiGHS models are disposed too
    let solved = 0;
    const created = vi.spyOn(highs, 'createModel');
    expectStop('A/B <= 1', rows, 'A/B <= 1', form, 'input', {}, { control: { onDmuSolved: () => void solved++ } });
    expect(solved).toBe(2);
    expect(created).toHaveBeenCalled();
    // B is worth at least as much as A, so the others can't compete with D1
    rows.D1.B = 2 ** -22;
    expectScores(runRatios(rows, 'A/B <= 1', form, 'input'), [0.75, 1, 0.75, 1]);
  });

  test.each(
    inEachForm<[Units, Units, string, number[]]>([
      [FAR, TOO_FAR, 'A/B >= 1', ONLY_A],
      [FAR_REVERSED, TOO_FAR_REVERSED, 'A/B <= 1', ONLY_B],
    ]),
  )('with a gap (%s, %s, units %j and %j, %s, scores %j)', (form, orientation, units, tooFar, restriction, expected) => {
    // D2 has no value for A, so its restriction is relaxed, and put back for
    // the DMUs after it. Its score is 5 / 4 over 6 / 2
    const gap: [number | null, number, number][] = [[null, 4, 5]];
    const options = { missing: 'yes' };
    expectScores(runRatios(ratioRows(units, gap), restriction, form, orientation, options), [...expected.slice(0, 2), 5 / 12, ...expected.slice(2)]);
    expectStop(restriction, ratioRows(tooFar, gap), restriction, form, orientation, options);
  });

  test.each(['env', 'multi'])('a zero and a large unit (%s)', (form) => {
    // D1 has no B, so it can only use A, and B is worth at least twice as much
    // as A. The others have no use for A
    const rows = ratioRows([1, 1e9]);
    rows.D1!.B = 0;
    expectScores(runRatios(rows, 'A/B <= 0.5', form, 'input'), [0, 1, 0, 0]);
  });

  test.each(['input', 'output'])('two phase (%s)', (orientation) => {
    // B is worth almost nothing, so D4, which is D2 with more B, has score 1
    // too, and the second phase must solve every DMU
    const rows = (units: Units) => {
      const data = ratioRows(units);
      data.D4 = { ...data.D2!, B: data.D2!.B! * 1.25 };
      return data;
    };
    const options = { MAXIMIZE_SLACKS: 'yes' };
    // closer to the limit, slacks can be too large for the solver
    const result = runRatios(rows([2 ** 20, 2 ** -20]), 'A/B >= 1', 'env', orientation, options);
    expectNear(result.scores.D4!, 1, 1e-6);
    expect(result.second!.dmus.map((d) => d.status)).toEqual(Array(5).fill('optimal'));
    expectStop('A/B >= 1', rows(TOO_FAR), 'A/B >= 1', 'env', orientation, options);
  });

  test('a model made without the texts of its restrictions describes them', () => {
    const spec: ModelSpec = {
      ...sizesSpec('env'),
      inputs: ['A', 'B'],
      outputs: ['O'],
      priceRatioBounds: [{ key: { kind: 'ratio', numerator: 'A', denominator: 'B' }, lower: null, upper: 5 }],
    };
    const ctx = createContext(highs, dataOf(ratioRows([1e12, 1e-4])));
    expect(() => runModel(ctx, spec, ctx.codeOrder)).toThrow('Price ratio restriction <A/B <= 5> can\'t be used');
  });
});

/** I1, I2 and O1 (of 100) of D0 to D9, and which of the gaps E0 to E4 have. */
const SMALL_SLACKS: { dmus: [number, number, number][]; more: number[] }[] = [
  {
    dmus: [
      [28, 6.8, 68], [32, 10, 60], [54, 6.5, 74], [24, 7.8, 25], [20, 6.8, 43],
      [16, 9.4, 92], [36, 5.2, 39], [49, 3.6, 32], [28, 3.4, 54], [57, 9, 62],
    ],
    more: [1, 3, 3, 4, 2],
  },
  {
    dmus: [
      [58, 3, 93], [91, 2.5, 33], [10, 8.7, 60], [28, 8.2, 30], [34, 3.1, 13],
      [95, 4, 67], [91, 5.9, 26], [89, 8, 16], [87, 4.1, 89], [74, 4.7, 98],
    ],
    more: [4, 2, 4, 2, 4],
  },
  {
    dmus: [
      [56, 7.1, 61], [17, 2.2, 48], [93, 6.5, 42], [40, 10, 65], [75, 7.3, 84],
      [42, 2.8, 17], [96, 8.4, 51], [31, 1.6, 45], [100, 9.9, 25], [16, 8.6, 38],
    ],
    more: [2, 4, 4, 1, 4],
  },
  {
    dmus: [
      [55, 5.2, 68], [11, 9.8, 24], [70, 3.4, 77], [25, 8.6, 36], [15, 5.9, 23],
      [61, 9.6, 29], [89, 9.4, 92], [71, 7.9, 14], [99, 6.6, 30], [16, 7, 16],
    ],
    more: [1, 1, 1, 0, 0],
  },
  {
    dmus: [
      [27, 3.7, 92], [21, 2.5, 42], [18, 9.8, 61], [14, 7.9, 64], [70, 6.7, 53],
      [99, 6.8, 77], [34, 8.7, 84], [42, 6.3, 28], [36, 6.2, 19], [86, 4.4, 61],
    ],
    more: [2, 0, 1, 1, 0],
  },
  {
    dmus: [
      [59, 4.4, 10], [44, 4.8, 14], [13, 8.1, 47], [39, 6.1, 11], [93, 2, 38],
      [48, 9.2, 92], [90, 1.2, 21], [84, 5.5, 51], [96, 6.6, 14], [33, 2, 12],
    ],
    more: [4, 2, 4, 1, 1],
  },
  {
    dmus: [
      [99, 1, 97], [11, 10, 50], [74, 6, 32], [58, 5.8, 67], [35, 3.7, 30],
      [86, 8.3, 80], [44, 1.9, 90], [68, 9.1, 27], [65, 8.4, 84], [74, 2.4, 93],
    ],
    more: [2, 1, 0, 4, 4],
  },
  {
    dmus: [
      [38, 1.6, 60], [68, 6.5, 100], [54, 2.1, 18], [15, 6.6, 63], [12, 8.2, 29],
      [71, 2.3, 98], [21, 4.7, 90], [96, 2.2, 81], [82, 2.8, 27], [80, 8.4, 28],
    ],
    more: [1, 2, 4, 3, 0],
  },
  {
    dmus: [
      [92, 7.2, 51], [24, 9.6, 70], [46, 3.9, 54], [39, 1.4, 11], [38, 7.4, 24],
      [80, 2.1, 26], [70, 9, 16], [71, 5.4, 75], [71, 3.6, 73], [16, 9.5, 74],
    ],
    more: [4, 2, 0, 4, 4],
  },
  {
    dmus: [
      [77, 2.3, 98], [33, 1.5, 84], [100, 3.9, 69], [98, 1.1, 24], [38, 5.6, 51],
      [25, 9, 48], [23, 4.9, 49], [99, 6.6, 89], [34, 5.1, 21], [30, 5.3, 86],
    ],
    more: [4, 1, 1, 3, 0],
  },
];
