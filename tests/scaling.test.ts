/**
 * The scales that inputs and outputs are divided by before the models are
 * solved (src/core/scaling.ts). HiGHS works with absolute tolerances, so data
 * in extreme units gave wrong scores without them. These are pyDEA's own
 * tests (tests/test_data_scales.py), on the same data.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { checkRadialResult, makeParameters, runDea, solveEnvelopment, solveMultiplier } from '../src/core/index.ts';
import type { DeaData, ModelOutcome } from '../src/core/index.ts';
import { createContext } from '../src/core/models.ts';
import type { ModelSpec } from '../src/core/models.ts';
import { columnScales, nearestPowerOfTwo, scaleSpec } from '../src/core/scaling.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import { LpProblem } from '../src/solver/problem.ts';

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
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
function run(rows: Rows, options: Options, inputs = INPUTS, outputs = OUTPUTS): Result {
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
  test.each(Object.keys(OPTIONS))('the units do not matter: %s', (name) => {
    const options = OPTIONS[name]!;
    const plain = runOptions(options);
    const changed = runOptions(options, FACTORS);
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
