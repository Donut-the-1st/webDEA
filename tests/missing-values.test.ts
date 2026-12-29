/**
 * The missing values option checked on its own: the data step, and the
 * scores with dummy values against the definition: a missing output counts as
 * 0, and a missing input is left out of the model of the DMU that lacks it
 * (missing-inputs.ts). These are pyDEA's own checks (tests/test_missing_values.py); the reference cases
 * *_missing_* compare whole runs with pyDEA's.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { codeMissingValues, DeaError, leaveOutMissingValues, makeParameters, prepareData, runDea } from '../src/core/index.ts';
import type { RunOutcome, SourceData } from '../src/core/index.ts';
import { createHighs, ReusableLp } from '../src/solver/index.ts';
import type { Highs, RowInput } from '../src/solver/index.ts';
import { sheetCells, solutionSheets } from '../src/io/index.ts';
import { loadReference, referenceCases } from './reference.ts';

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
});

type Row = Record<string, number | null>;
type Rows = Record<string, Row>;

function source(rows: Rows, categories = Object.keys(Object.values(rows)[0]!)): SourceData {
  return { dmus: Object.keys(rows), categories, values: Object.values(rows).map((row) => categories.map((c) => row[c] ?? null)) };
}

function run(rows: Rows, inputs: string[], outputs: string[], options: Record<string, string>): RunOutcome {
  return runDea(
    highs,
    source(rows, [...inputs, ...outputs]),
    makeParameters({
      INPUT_CATEGORIES: inputs.join(';'),
      OUTPUT_CATEGORIES: outputs.join(';'),
      MULTIPLIER_MODEL_TOLERANCE: '0',
      MISSING_VALUES: 'dummy values',
      ...options,
    }),
  );
}

/** The scores of the first model by DMU; null for a DMU without a valid score. */
const scoresByName = (...args: Parameters<typeof run>) => Object.fromEntries(run(...args).models[0]!.dmus.map((d) => [d.name, d.efficiency ?? null]));
const near = (scores: Record<string, number>) => Object.fromEntries(Object.entries(scores).map(([name, score]) => [name, expect.closeTo(score, 9)]));

const sets = (inputs: string[], outputs: string[], excluded: string[] = [], nonDiscretionary: string[] = []) => ({
  inputs: new Set(inputs),
  outputs: new Set(outputs),
  excluded: new Set(excluded),
  nonDiscretionary: new Set(nonDiscretionary),
});

describe('the data step', () => {
  test('leave out: DMUs with a gap in a used category, and unused categories with a gap', () => {
    const data: SourceData = {
      dmus: ['A', 'B', 'C', 'D'],
      categories: ['I1', 'X', 'O1', 'Y'],
      values: [[1, null, 2, 3], [null, 1, null, 3], [2, 1, 3, 4], [3, 1]],
    };
    // D's row is short: it has no value for O1 and Y
    expect(leaveOutMissingValues(data, new Set(['I1', 'O1']))).toEqual({
      data: { dmus: ['A', 'C'], categories: ['I1', 'O1'], values: [[1, 2], [2, 3]] },
      keptDmus: [0, 2],
      leftOut: [
        { name: 'B', index: 1, categories: ['I1', 'O1'] },
        { name: 'D', index: 3, categories: ['O1'] },
      ],
    });
  });

  test('dummy values: the largest value of an input, 0 for an output', () => {
    const data: SourceData = {
      dmus: ['A', 'B', 'C', 'D', 'E'],
      categories: ['I1', 'I2', 'O1', 'X', 'O2'],
      values: [[2, 1, 3, 1, 1], [null, 2, 4, null, 2], [8, 1, null, 2, 5], [null, 3, null, 1, 3], [9, 1, null, 1, null]],
    };
    // X is not used and has a gap; E has no output at all, so its 9 does not count
    expect(codeMissingValues(data, sets(['I1', 'I2'], ['O1', 'O2']))).toEqual({
      data: {
        dmus: ['A', 'B', 'C', 'D'],
        categories: ['I1', 'I2', 'O1', 'O2'],
        values: [[2, 1, 3, 1], [8, 2, 4, 2], [8, 1, 0, 5], [8, 3, 0, 3]],
        missing: [[1, 'I1'], [2, 'O1'], [3, 'I1'], [3, 'O1']],
      },
      keptDmus: [0, 1, 2, 3],
      leftOut: [{ name: 'E', index: 4, categories: ['O1', 'O2'] }],
    });
  });

  test('the dummy value of an input whose values are all 0 is 1', () => {
    const data = source({ A: { I1: 0, I2: 1, O1: 1 }, B: { I1: null, I2: 1, O1: 1 } });
    expect(codeMissingValues(data, sets(['I1', 'I2'], ['O1'])).data.values).toEqual([[0, 1, 1], [1, 1, 1]]);
  });

  test('gaps that dummy values cannot stand for', () => {
    expect(() => codeMissingValues(source({ A: { I1: 1, C: 1, O1: 2 }, B: { I1: 2, C: null, O1: 3 } }), sets(['I1'], ['O1'], ['C']))).toThrow(
      new DeaError('DMU <B> has no value for category <C>. Dummy values for missing data cannot be used for this category'),
    );
    expect(() => codeMissingValues(source({ A: { I1: 1, I2: null, O1: 2 }, B: { I1: 2, I2: null, O1: 3 } }), sets(['I1', 'I2'], ['O1']))).toThrow(
      new DeaError('Category <I2> has no values'),
    );
  });

  test('a DMU with no value for a discretionary category of a side is left out', () => {
    const data = source({ A: { I1: 2, I2: 1, O1: 3 }, B: { I1: null, I2: 2, O1: 4 }, C: { I1: 3, I2: 1, O1: 5 } });
    const base = { INPUT_CATEGORIES: 'I1;I2', OUTPUT_CATEGORIES: 'O1', MISSING_VALUES: 'dummy values' };
    const prepared = prepareData(data, makeParameters({ ...base, NON_DISCRETIONARY_CATEGORIES: 'I2' }));
    expect(prepared.keptDmus).toEqual([0, 2]);
    expect(prepared.warnings).toEqual([
      '1 DMU(s) left out because of no value for any discretionary input or for any discretionary output: B (no value for I1)',
    ]);
    // with I2 discretionary, B can be evaluated by it
    expect(prepareData(data, makeParameters(base)).warnings).toEqual([
      '1 missing value(s) replaced by dummy values, which the models leave out (Kuosmanen 2009): B (no value for I1)',
    ]);
  });

  test.each<{ row: (number | null)[]; nonDiscretionary?: string[]; expected: string[] | null }>([
    // I1, I2, I3, O1 of DMU B
    { row: [null, 0, 0, 4], expected: ['I1'] },
    { row: [null, 0, null, 4], expected: ['I1', 'I3'] },
    // one input above 0 is enough, however small
    { row: [null, 0, 1e-12, 4], expected: null },
    // no gap in an input: a DMU with only zero inputs stays
    { row: [0, 0, 0, 4], expected: null },
    // only the discretionary inputs count
    { row: [null, 0, 5, 4], nonDiscretionary: ['I3'], expected: ['I1'] },
    { row: [0, 0, null, 4], nonDiscretionary: ['I3'], expected: ['I3'] },
    { row: [null, 5, 0, 4], nonDiscretionary: ['I3'], expected: null },
    // with no discretionary input, any value is enough
    { row: [null, 0, 0, 4], nonDiscretionary: ['I1', 'I2', 'I3'], expected: null },
  ])('a DMU with a gap and only zero inputs is left out: $row, non-discretionary $nonDiscretionary', ({ row, nonDiscretionary, expected }) => {
    const data: SourceData = { dmus: ['A', 'B', 'C'], categories: ['I1', 'I2', 'I3', 'O1'], values: [[2, 1, 3, 3], row, [3, 1, 2, 5]] };
    const { keptDmus, leftOut } = codeMissingValues(data, sets(['I1', 'I2', 'I3'], ['O1'], [], nonDiscretionary));
    expect(leftOut.map((d) => [d.name, d.categories])).toEqual(expected ? [['B', expected]] : []);
    expect(keptDmus).toEqual(expected ? [0, 2] : [0, 1, 2]);
  });

  test.each<{ row: (number | null)[]; nonDiscretionary?: string[]; expected: string[] | null }>([
    // I1, O1, O2, O3 of DMU B
    { row: [4, null, 0, 0], expected: ['O1'] },
    { row: [4, null, 0, null], expected: ['O1', 'O3'] },
    { row: [4, null, 0, 1e-12], expected: null },
    { row: [4, 0, 0, 0], expected: null },
    { row: [4, null, 0, 5], nonDiscretionary: ['O3'], expected: ['O1'] },
    { row: [4, 0, 0, null], nonDiscretionary: ['O3'], expected: ['O3'] },
    { row: [4, null, 0, 0], nonDiscretionary: ['O1', 'O2', 'O3'], expected: null },
  ])('a DMU with a gap and only zero outputs is left out: $row, non-discretionary $nonDiscretionary', ({ row, nonDiscretionary, expected }) => {
    const data: SourceData = { dmus: ['A', 'B', 'C'], categories: ['I1', 'O1', 'O2', 'O3'], values: [[2, 1, 3, 3], row, [3, 1, 2, 5]] };
    const { keptDmus, leftOut } = codeMissingValues(data, sets(['I1'], ['O1', 'O2', 'O3'], [], nonDiscretionary));
    expect(leftOut.map((d) => [d.name, d.categories])).toEqual(expected ? [['B', expected]] : []);
    expect(keptDmus).toEqual(expected ? [0, 2] : [0, 1, 2]);
  });

  test('a run names the DMUs with a gap and only zero outputs', () => {
    // C lacks an input and an output, and has 0 for the others: it is named once
    const rows: Rows = {
      A: { I1: 2, I2: 1, O1: 3, O2: 1 },
      B: { I1: 1, I2: 2, O1: null, O2: 0 },
      C: { I1: null, I2: 0, O1: 0, O2: null },
      D: { I1: 3, I2: 1, O1: 0, O2: null },
      E: { I1: 3, I2: 2, O1: 5, O2: 0 },
    };
    const outcome = run(rows, ['I1', 'I2'], ['O1', 'O2'], { DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'output' });
    expect(outcome.warnings).toEqual([
      '1 DMU(s) left out because an input has no value and every other input is 0: C (no value for I1, O2)',
      '2 DMU(s) left out because an output has no value and every other output is 0: B (no value for O1); D (no value for O2)',
    ]);
    expect(outcome.models[0]!.dmus.map((d) => d.name)).toEqual(['A', 'E']);
  });

  test.each([['', ''], ['I3', 'discretionary ']])('a run names the DMUs with a gap and only zero inputs (non-discretionary: %s)', (nonDiscretionary, kind) => {
    // B and E each lack an input and have 0 for the others; D has no input at all, which has its own warning
    const rows: Rows = {
      A: { I1: 2, I2: 1, I3: 1, O1: 3 },
      B: { I1: null, I2: 0, I3: 0, O1: 4 },
      C: { I1: 3, I2: 1, I3: 2, O1: 5 },
      D: { I1: null, I2: null, I3: null, O1: 5 },
      E: { I1: 0, I2: null, I3: 0, O1: 2 },
    };
    const outcome = run(rows, ['I1', 'I2', 'I3'], ['O1'], {
      DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', NON_DISCRETIONARY_CATEGORIES: nonDiscretionary,
    });
    expect(outcome.warnings).toEqual([
      `1 DMU(s) left out because of no value for any ${kind}input or for any ${kind}output: D (no value for I1, I2, I3)`,
      `2 DMU(s) left out because an input has no value and every other ${kind}input is 0: B (no value for I1); E (no value for I2)`,
    ]);
    expect(outcome.models[0]!.dmus.map((d) => d.name)).toEqual(['A', 'C']);
    expect(outcome.leftOut.map((d) => d.name)).toEqual(['B', 'D', 'E']);
  });

  test('the categorical variable is one name, also with ";" in it', () => {
    const rows: Rows = {
      A: { I1: 2, O1: 3, a: 1, b: 1, 'a;b': 1 },
      B: { I1: 4, O1: 3, a: 1, b: 1, 'a;b': 2 },
      C: { I1: 3, O1: 5, a: 2, b: 1, 'a;b': 2 },
      D: { I1: 5, O1: 6, a: 2, b: 1, 'a;b': 2 },
    };
    const parameters = {
      INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', CATEGORICAL_CATEGORY: 'a;b',
      DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input',
    };
    const runWith = (dmu: string, change: Row, MISSING_VALUES = '') =>
      runDea(highs, source({ ...rows, [dmu]: { ...rows[dmu]!, ...change } }), makeParameters({ ...parameters, MISSING_VALUES }));
    const complete = runWith('A', {});
    // B is left out, which changes no other score
    const gap = runWith('B', { 'a;b': null });
    expect(gap.warnings).toEqual(['1 DMU(s) left out because of missing values: B (no value for a;b)']);
    expect(gap.models[0]!.dmus.map((d) => d.efficiency)).toEqual([0, 2, 3].map((d) => complete.models[0]!.dmus[d]!.efficiency));
    expect(() => runWith('B', { 'a;b': null }, 'dummy values')).toThrow(
      new DeaError('DMU <B> has no value for category <a;b>. Dummy values for missing data cannot be used for this category'),
    );
    expect(() => runWith('B', { 'a;b': -1 })).toThrow(
      new DeaError('DMU <B> has the value -1.0 for category <a;b>. Values must not be negative. Correct it, or stop using a;b.'),
    );
    // the columns a and b are not used
    const unused = runWith('C', { a: null });
    expect(unused.warnings).toEqual([]);
    expect(unused.models).toEqual(complete.models);
  });

  test('every DMU left out stops the run', () => {
    const data = source({ A: { I1: 1, O1: null }, B: { I1: 2, O1: null } });
    for (const MISSING_VALUES of ['', 'dummy values']) {
      expect(() => prepareData(data, makeParameters({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', MISSING_VALUES }))).toThrow(
        new DeaError('Every DMU has a missing value for a category the model uses: A (no value for O1); B (no value for O1)'),
      );
    }
  });

  test('complete data is used as it is, whatever the option', () => {
    const data = source({ A: { I1: 1, O1: 2 }, B: { I1: 2, O1: 3 } });
    for (const MISSING_VALUES of ['', 'leave out', 'dummy values']) {
      const prepared = prepareData(data, makeParameters({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', MISSING_VALUES }));
      expect(prepared).toEqual({ data, keptDmus: [0, 1], leftOut: [], warnings: [] });
    }
  });
});

const COMPLETE: Rows = {
  A: { I1: 2, I2: 5, O1: 3, O2: 1 },
  B: { I1: 4, I2: 2, O1: 4, O2: 2 },
  C: { I1: 3, I2: 2, O1: 5, O2: 2 },
  D: { I1: 4, I2: 3, O1: 2, O2: 3 },
  E: { I1: 5, I2: 6, O1: 6, O2: 4 },
  F: { I1: 1, I2: 7, O1: 2, O2: 2 },
};
const INPUTS = ['I1', 'I2'];
const OUTPUTS = ['O1', 'O2'];

// Theorem 1 of Kuosmanen (2009) when only E has gaps. It also holds when F has the same gaps
describe('a DMU with gaps gets its score without those categories', () => {
  const restrictions = ['PRICE_RATIO_RESTRICTIONS', 'ABS_WEIGHT_RESTRICTIONS', 'VIRTUAL_WEIGHT_RESTRICTIONS'];
  const options: Record<string, string>[] = [
    { DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input' },
    { DEA_FORM: 'env', RETURN_TO_SCALE: 'VRS', ORIENTATION: 'output' },
    { DEA_FORM: 'multi', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'output' },
    { DEA_FORM: 'multi', RETURN_TO_SCALE: 'VRS', ORIENTATION: 'input' },
    { DEA_FORM: 'env', RETURN_TO_SCALE: 'NIRS', ORIENTATION: 'input' },
    { DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', MAXIMIZE_SLACKS: 'yes' },
    { DEA_FORM: 'env', RETURN_TO_SCALE: 'VRS', ORIENTATION: 'input', USE_SUPER_EFFICIENCY: 'yes' },
    { DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'non', MODEL_TYPE: 'SBM' },
    { DEA_FORM: 'env', RETURN_TO_SCALE: 'VRS', ORIENTATION: 'input', MODEL_TYPE: 'SBM' },
    { DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', PRICE_RATIO_RESTRICTIONS: 'I1/I2 >= 0.5; O2/O1 <= 2' },
    { DEA_FORM: 'multi', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', ABS_WEIGHT_RESTRICTIONS: 'I1 >= 0.01; O1 <= 1' },
    { DEA_FORM: 'env', RETURN_TO_SCALE: 'VRS', ORIENTATION: 'output', VIRTUAL_WEIGHT_RESTRICTIONS: 'I1 >= 0.1; O2 >= 0.1' },
  ];
  describe.each(options)('$DEA_FORM $RETURN_TO_SCALE $ORIENTATION $MODEL_TYPE', (option) => {
    test.each([[['I1']], [['O2']], [['I1', 'O1']], [['I2', 'O2']]])('without %j', (gaps) => {
      const scoreOf = (name: string, outcome: RunOutcome) => {
        const d = outcome.models[0]!.dmus.find((e) => e.name === name)!;
        return d.status === 'optimal' ? d.efficiency! : d.status;
      };
      const reduced = { ...option };
      for (const name of restrictions) {
        if (reduced[name]) reduced[name] = reduced[name].split(';').map((r) => r.trim()).filter((r) => !gaps.some((c) => r.includes(c))).join(';');
      }
      const without = (categories: string[]) => categories.filter((c) => !gaps.includes(c));
      const outcomeWithout = run(COMPLETE, without(INPUTS), without(OUTPUTS), reduced);
      for (const incomplete of option.USE_SUPER_EFFICIENCY ? [['E']] : [['E'], ['E', 'F']]) {
        const rows = structuredClone(COMPLETE);
        for (const name of incomplete) for (const c of gaps) rows[name]![c] = null;
        const outcome = run(rows, INPUTS, OUTPUTS, option);
        for (const name of incomplete) {
          const got = scoreOf(name, outcome);
          const want = scoreOf(name, outcomeWithout);
          if (typeof want === 'string') expect(typeof got).toBe('string');
          else expect(Math.abs((got as number) - want)).toBeLessThanOrEqual(1e-9);
        }
      }
    });
  });
});

/**
 * An independent multiplier LP with missing values, written from the
 * definition: a DMU with no value for an input that the DMU has gives no
 * constraint; an input the DMU has no value for counts 0 for every DMU, so it
 * is left out; a missing output is 0. I1/I2 >= ratio is left out if the DMU
 * has no value for either. Returns null if the LP has no optimal solution.
 */
function limitScore(rows: Rows, dmu: string, rts: 'CRS' | 'VRS', orientation: 'input' | 'output', ratio?: number): number | null {
  const own = rows[dmu]!;
  const x = (other: Row, c: string): number => (own[c] === null ? 0 : other[c]!);
  // columns: v (inputs), u (outputs), w
  const inputPart = (other: Row, sign: number) => INPUTS.map((c) => sign * x(other, c));
  const outputPart = (other: Row, sign: number) => OUTPUTS.map((c) => sign * (other[c] ?? 0));
  const free = rts === 'VRS' ? 1 : 0;
  const cols = [0, 1, 2, 3, 4];
  const input = orientation === 'input';
  const zeros = [0, 0];
  const lpRows: RowInput[] = [
    { lower: 1, upper: 1, cols, values: input ? [...inputPart(own, 1), ...zeros, 0] : [...zeros, ...outputPart(own, 1), 0] },
  ];
  for (const other of Object.values(rows)) {
    if (INPUTS.some((c) => own[c] !== null && other[c] === null)) continue;
    // input: u y - v x + w <= 0; output: v x - u y + w >= 0
    lpRows.push(
      input
        ? { lower: -Infinity, upper: 0, cols, values: [...inputPart(other, -1), ...outputPart(other, 1), free] }
        : { lower: 0, upper: Infinity, cols, values: [...inputPart(other, 1), ...outputPart(other, -1), free] },
    );
  }
  if (ratio !== undefined && INPUTS.every((c) => own[c] !== null)) lpRows.push({ lower: 0, upper: Infinity, cols, values: [1, -ratio, 0, 0, 0] });
  using lp = new ReusableLp(highs, {
    sense: input ? 'maximize' : 'minimize',
    cost: input ? [...zeros, ...outputPart(own, 1), free] : [...inputPart(own, 1), ...zeros, free],
    colLower: [0, 0, 0, 0, -Infinity],
    colUpper: [Infinity, Infinity, Infinity, Infinity, Infinity],
    rows: lpRows,
  });
  const solution = lp.solve();
  if (solution.status !== 'optimal') return null;
  return input ? solution.objective : 1 / solution.objective;
}

/** Two inputs and two outputs, I1 over `spread` orders of magnitude, and gaps that leave each DMU an input and an output. */
function randomRows(seed: number, count: number, spread: number, gapShare: number): Rows {
  let state = seed;
  const random = () => {
    // mulberry32
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const uniform = (low: number, high: number) => low + (high - low) * random();
  const rows: Rows = {};
  for (let k = 0; k < count; k++) {
    const i1 = 10 ** uniform(1, 1 + spread);
    const i2 = uniform(10, 1000);
    const row: Row = { I1: i1, I2: i2, O1: i1 ** 0.5 * i2 ** 0.3 * uniform(0.4, 1), O2: i1 ** 0.3 * i2 ** 0.4 * uniform(0.4, 1) };
    for (const pair of [INPUTS, OUTPUTS]) {
      const gap = pair.filter(() => random() < gapShare);
      if (gap.length) row[gap[0]!] = null;
    }
    rows[`D${String(k).padStart(2, '0')}`] = row;
  }
  return rows;
}

describe('scores agree with an independent LP of the limit model', () => {
  // with seed 7, I1 spans five orders of magnitude
  const cases = [[3, 2], [7, 5]].flatMap(([seed, spread]) =>
    (['CRS', 'VRS'] as const).flatMap((rts) =>
      (['input', 'output'] as const).flatMap((orientation) => ['env', 'multi'].map((form) => ({ seed: seed!, spread: spread!, rts, orientation, form }))),
    ),
  );
  test.each(cases)('$form $rts $orientation, seed $seed', ({ seed, spread, rts, orientation, form }) => {
    const rows = randomRows(seed, 30, spread, 0.15);
    expect(Object.values(rows).flatMap((row) => Object.values(row)).filter((v) => v === null).length).toBeGreaterThanOrEqual(5);
    const outcome = run(rows, INPUTS, OUTPUTS, { DEA_FORM: form, RETURN_TO_SCALE: rts, ORIENTATION: orientation, PRICE_RATIO_RESTRICTIONS: 'I1/I2 >= 0.5' });
    for (const d of outcome.models[0]!.dmus) {
      const want = limitScore(rows, d.name, rts, orientation, 0.5);
      if (want === null) expect(d.efficiency, d.name).toBeUndefined();
      else expect(Math.abs(d.efficiency! - want), `${d.name}: ${d.efficiency} vs ${want}`).toBeLessThanOrEqual(1e-7);
    }
  });
});

test.each(['env', 'multi'])('a DMU without an input is no peer of the DMUs that have it (%s form)', (form) => {
  // G's outputs would make it the only peer; H has no value for I2 either
  const rows: Rows = { ...COMPLETE, G: { I1: 1, I2: null, O1: 50, O2: 50 }, H: { I1: 2, I2: null, O1: 3, O2: 3 } };
  const { dmus } = run(rows, INPUTS, OUTPUTS, { DEA_FORM: form, RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input' }).models[0]!;
  for (const d of dmus.filter((e) => e.name in COMPLETE)) expect(Object.keys(d.lambdas!), d.name).not.toContain('G');
  const h = dmus.find((d) => d.name === 'H')!;
  expect(Object.keys(h.lambdas!)).toContain('G');
  expect(h.efficiency).toBeCloseTo(limitScore(rows, 'H', 'CRS', 'input')!, 12);
});

test.each(['env', 'multi'])('a gap shared with another DMU does not count (%s form)', (form) => {
  const rows: Rows = { D1: { I1: 1, I2: null, O1: 10 }, D2: { I1: 2, I2: null, O1: 4 }, D3: { I1: 1, I2: 5, O1: 1 } };
  expect(scoresByName(rows, ['I1', 'I2'], ['O1'], { DEA_FORM: form, RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input' })).toEqual(
    near({ D1: 1, D2: 0.2, D3: 1 }),
  );
});

test.each(['env', 'multi'])('example 2 of Kuosmanen (%s form)', (form) => {
  const rows: Rows = {
    A: { x1: 10, x2: null, y: 1 }, B: { x1: 20, x2: 20, y: 1 }, C: { x1: 50, x2: 10, y: 1 },
    D: { x1: 30, x2: 40, y: 1 }, E: { x1: 40, x2: null, y: 1 },
  };
  expect(scoresByName(rows, ['x1', 'x2'], ['y'], { DEA_FORM: form, RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input' })).toEqual(
    near({ A: 1, B: 1, C: 1, D: 2 / 3, E: 0.25 }),
  );
});

test.each([40, 90, 200])('score of a DMU with a gap with a tolerance, the largest I1 being %d', (value) => {
  const rows: Rows = {
    A: { I1: 2, I2: 5, O1: 3, O2: 1 }, B: { I1: null, I2: 2, O1: 4, O2: 2 },
    C: { I1: 3, I2: 2, O1: 5, O2: 2 }, D: { I1: value, I2: 30, O1: 20, O2: 9 },
  };
  const { dmus } = run(rows, INPUTS, OUTPUTS, {
    DEA_FORM: 'multi', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', MULTIPLIER_MODEL_TOLERANCE: '0.01',
  }).models[0]!;
  const [b, c] = ['B', 'C'].map((name) => dmus.find((d) => d.name === name)!);
  expect(b!.efficiency).toBeCloseTo(0.99, 9);
  expect(b!.inputDuals!.I1).toBe(0);
  // C comes after B: its weight has its lower bound again
  expect(c!.inputDuals!.I1).toBeGreaterThanOrEqual(0.01 - 1e-9);
});

test('non-discretionary weight after a DMU with a gap', () => {
  // the lower bound of a non-discretionary weight is 0, not the tolerance,
  // also after B, which has no value for I2. D is compared with C on I1 and
  // O1, 1 to 2; any weight of I2 would lower its score
  const rows: Rows = { A: { I1: 2, I2: 5, O1: 3 }, B: { I1: 4, I2: null, O1: 4 }, C: { I1: 3, I2: 50, O1: 6 }, D: { I1: 4, I2: 60, O1: 4 } };
  const d = run(rows, INPUTS, ['O1'], {
    DEA_FORM: 'multi', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', NON_DISCRETIONARY_CATEGORIES: 'I2', MULTIPLIER_MODEL_TOLERANCE: '0.01',
  }).models[0]!.dmus.find((e) => e.name === 'D')!;
  expect(d.efficiency).toBeCloseTo(0.5, 9);
  expect(d.inputDuals!.I2).toBeCloseTo(0, 9);
});

test.each(['env', 'multi'])('super efficiency with a virtual restriction on an input only one DMU has (%s form)', (form) => {
  const rows: Rows = { A: { I1: 2, I2: 5, O1: 3 }, B: { I1: 4, I2: null, O1: 4 }, C: { I1: 3, I2: null, O1: 5 } };
  const outcome = run(rows, INPUTS, ['O1'], {
    DEA_FORM: form, RETURN_TO_SCALE: 'VRS', ORIENTATION: 'input', USE_SUPER_EFFICIENCY: 'yes', VIRTUAL_WEIGHT_RESTRICTIONS: 'I2 >= 0.2',
  });
  expect(outcome.models[0]!.dmus.map((d) => d.name)).toEqual(['A', 'B', 'C']);
  expect(outcome.models[0]!.dmus.every((d) => d.status !== 'notSolved')).toBe(true);
});

test.each(['env', 'multi'])('inputs whose names differ only in a space are told apart (%s form)', (form) => {
  // the LP gives both inputs' variables the same name
  const rows = (d: number | null): Rows => ({
    A: { 'Staff cost': 2, Staff_cost: 5, O1: 1 },
    B: { 'Staff cost': 4, Staff_cost: 2, O1: 3 },
    C: { 'Staff cost': 3, Staff_cost: 3, O1: 2 },
    D: { 'Staff cost': d, Staff_cost: 1, O1: 4 },
  });
  const scores = (d: number | null, restriction: string) =>
    run(rows(d), ['Staff cost', 'Staff_cost'], ['O1'], {
      DEA_FORM: form, RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', ABS_WEIGHT_RESTRICTIONS: restriction,
    }).models[0]!.dmus.map((dmu) => dmu.efficiency);
  const near = (...values: number[]) => values.map((value) => expect.closeTo(value, 9));
  // D has no value for the first input, so the others are compared without D:
  // B has the largest O1 / Staff cost, 3 / 4
  expect(scores(null, '')).toEqual(near(2 / 3, 1, 8 / 9, 1));
  // one input left out: O1 over the other input, divided by the largest
  expect(scores(6, 'Staff cost <= 0')).toEqual(near(0.05, 0.375, 1 / 6, 1));
  expect(scores(6, 'Staff_cost <= 0')).toEqual(near(2 / 3, 1, 8 / 9, 8 / 9));
});

test('the reference set has cases for both options, every form and the errors', () => {
  const cases = referenceCases().filter((c) => c.includes('_missing_'));
  for (const prefix of ['env_missing_leave_out', 'multi_missing_leave_out', 'sbm_missing_leave_out', 'env_missing_dummy', 'multi_missing_dummy', 'sbm_missing_dummy', 'error_missing']) {
    expect(cases.some((c) => c.startsWith(prefix)), prefix).toBe(true);
  }
  expect(loadReference('env_missing_dummy_rts').missingValues!.length).toBeGreaterThan(0);
});

describe('the EfficiencyScores sheet marks DMUs with gaps', () => {
  // pyDEA's test: F has no input, so the run leaves it out
  const rows: Rows = {
    A: { x1: 10, x2: null, y: 1, z: 1, level: 1 },
    B: { x1: 20, x2: 20, y: 1, z: 1, level: 1 },
    C: { x1: 50, x2: 10, y: null, z: 2, level: 1 },
    F: { x1: null, x2: null, y: 1, z: 1, level: 1 },
    G: { x1: 30, x2: null, y: null, z: 3, level: 1 },
  };

  /** The rows of a sheet below the model's label, each as its list of cells. */
  function sheetRows(data: SourceData, inputs: string, outputs: string, options: Record<string, string>) {
    const params = makeParameters({ INPUT_CATEGORIES: inputs, OUTPUT_CATEGORIES: outputs, DEA_FORM: 'env', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', ...options });
    const outcome = runDea(highs, data, params);
    const sheets = solutionSheets({ outcome, input: { dmuNames: data.dmus }, params, runDate: new Date(), seconds: 0 });
    const read = (name: string) =>
      [...sheetCells(sheets.find((s) => s.name === name)!)].sort((a, b) => a[0] - b[0]).map(([, row]) => [...row].sort((a, b) => a[0] - b[0]));
    return {
      scores: read('EfficiencyScores').slice(1),
      parameterNames: read('Parameters').map((row) => row[0]![1]),
    };
  }

  test.each<Record<string, string>>([{}, { CATEGORICAL_CATEGORY: 'level' }])('in the last column, with dummy values %j', (options) => {
    const { scores, parameterNames } = sheetRows(source(rows), 'x1;x2', 'y;z', { MISSING_VALUES: 'dummy values', ...options });
    const [header, ...dmus] = scores;
    const column = options.CATEGORICAL_CATEGORY ? 3 : 2;
    expect(header!.at(-1)).toEqual([column, 'Missing values']);
    const notes = Object.fromEntries(dmus.map((row) => [row[0]![1], new Map(row).get(column) ?? null]));
    expect(notes).toEqual({ A: 'No value for x2', B: null, C: 'No value for y', G: 'No value for x2, y' });
    // F stays on the Parameters sheet only
    expect(parameterNames).toContain('F');
  });

  test('there is no column when the DMUs with gaps are left out', () => {
    const { scores } = sheetRows(source(rows), 'x1;x2', 'y;z', { MISSING_VALUES: 'leave out' });
    expect(scores[0]!.map(([, value]) => value)).toEqual(['DMU', 'Efficiency']);
  });

  test('there is no column for dummy values on complete data', () => {
    const complete = source({ A: { x: 1, y: 1 }, B: { x: 2, y: 1 } });
    const { scores } = sheetRows(complete, 'x', 'y', { MISSING_VALUES: 'dummy values' });
    expect(scores.map((row) => row.length)).toEqual([2, 2, 2]);
  });

  test('the categories are sorted as on the Parameters sheet, not in the data\'s order', () => {
    const data = source({ A: { x2: null, x1: 1, O1: null, O2: 1 }, B: { x2: 1, x1: 1, O1: 1, O2: 1 } });
    const { scores } = sheetRows(data, 'x2;x1', 'O1;O2', { MISSING_VALUES: 'dummy values' });
    expect(new Map(scores[1]).get(2)).toBe('No value for O1, x2');
  });
});
