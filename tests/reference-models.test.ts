/**
 * webDEA's runs against pyDEA's, for every case of the reference set
 * (tests/reference, pyDEA 3fee3af, PYTHONHASHSEED=0).
 *
 * - Statuses, efficiency scores (within 1e-9), efficiency flags,
 *   returns-to-scale labels, peel-the-onion ranks and numerical warnings
 *   must match.
 * - Lambdas and duals are compared exactly where webDEA builds the same LP
 *   as pyDEA (EXACT below); elsewhere pyDEA's LP depends on Python's string
 *   hashing and they are judged by tests/validity.test.ts.
 * - Error cases must stop with pyDEA's message.
 * - The page runs with the categories in the parameters' order, not pyDEA's
 *   hash order. With that order too, statuses, scores, labels, ranks and
 *   warnings must match pyDEA's.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { DeaError, runDea } from '../src/core/index.ts';
import type { DeaData, DmuOutcome, ModelOutcome, RunOutcome } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import {
  caseDataFile,
  categoryOrder,
  loadReference,
  num,
  readSmallCsv,
  referenceCases,
  referenceData,
  STATUS,
} from './reference.ts';
import type { Reference, ReferenceDmu, ReferenceModel, Num } from './reference.ts';

const SCORE_TOLERANCE = 1e-9;

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
});

const cases = referenceCases();
const solvedCases = cases.filter((c) => !c.startsWith('error_'));
const errorCases = cases.filter((c) => c.startsWith('error_'));

/**
 * Cases whose lambdas and duals webDEA must reproduce bit for bit: LPs whose
 * layout pyDEA does not take from Python's hash order. Multiplier LPs are
 * never in this list (pyDEA creates their DMU rows in set order).
 */
const EXACT: ReadonlySet<string> = new Set(solvedCases.filter((c) => !c.startsWith('multi_')));

const runs = new Map<string, RunOutcome>();
function runCase(name: string, reference: Reference): RunOutcome {
  let result = runs.get(name);
  if (!result) {
    result = runDea(highs, referenceData(reference), reference.parameters, { categoryOrder: categoryOrder(reference) });
    runs.set(name, result);
  }
  return result;
}

function expectScore(got: number | undefined, want: number, label: string) {
  if (!Number.isFinite(want)) expect(got, label).toBe(want);
  else expect(Math.abs(got! - want), `${label}: ${got} vs ${want}`).toBeLessThanOrEqual(SCORE_TOLERANCE);
}

function compareDmu(got: DmuOutcome, want: ReferenceDmu, label: string) {
  expect(got.name, label).toBe(String(want.name));
  expect(got.status, `${label} status`).toBe(STATUS[want.status]);
  if (want.efficiency === undefined) expect(got.efficiency, `${label} efficiency`).toBeUndefined();
  else expectScore(got.efficiency, num(want.efficiency), `${label} efficiency`);
  expect(got.efficient, `${label} efficient`).toBe(want.efficient);
  expect(got.rtsClassification, `${label} RTS classification`).toBe(want.rtsClassification);
  expect(got.warnings, `${label} warnings`).toEqual(want.warnings);
  expect(got.onionRank, `${label} onion rank`).toBe(want.onionRank);
  const within = want.superEfficiencyWithinTier;
  if (typeof within === 'string' && !['inf', '-inf', 'nan'].includes(within)) {
    expect(got.superEfficiencyWithinTier, `${label} super efficiency within tier`).toBe(within);
  } else if (within === undefined) {
    expect(got.superEfficiencyWithinTier, `${label} super efficiency within tier`).toBeUndefined();
  } else {
    expectScore(got.superEfficiencyWithinTier as number, num(within as Num), `${label} super efficiency within tier`);
  }
}

function compareModel(got: ModelOutcome, want: ReferenceModel) {
  expect(got.model).toBe(want.model);
  expect(got.measure).toBe(want.measure);
  expect(got.orientation).toBe(want.orientation);
  expect(got.returnsToScale).toBe(want.returnsToScale);
  expect(got.phase).toBe(want.phase);
  expect(got.solutionType).toBe(want.solutionType);
  expect(got.rtsLabel).toBe(want.rtsLabel);
  expect(got.dmus).toHaveLength(want.dmus.length);
  want.dmus.forEach((d, i) => compareDmu(got.dmus[i]!, d, `${want.model}, DMU ${d.name}`));
}

const record = (r: Record<string, number | 'inf' | '-inf' | 'nan'> | undefined) =>
  r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, num(v)]));

describe.each(solvedCases)('%s', (name) => {
  const reference = loadReference(name);

  test('statuses, scores, labels, ranks and warnings match pyDEA', () => {
    const result = runCase(name, reference);
    expect(result.errors).toEqual(reference.errors);
    expect(result.models.map((m) => m.model)).toEqual(reference.models!.map((m) => m.model));
    result.models.forEach((m, i) => compareModel(m, reference.models![i]!));
  });

  test("with the parameters' category order (as the page runs), statuses, scores, labels, ranks and warnings match pyDEA", () => {
    const result = runDea(highs, referenceData(reference), reference.parameters);
    expect(result.errors).toEqual(reference.errors);
    expect(result.models.map((m) => m.model)).toEqual(reference.models!.map((m) => m.model));
    result.models.forEach((m, i) => compareModel(m, reference.models![i]!));
  });

  test.runIf(EXACT.has(name))('lambdas and duals are identical to pyDEA', () => {
    const result = runCase(name, reference);
    result.models.forEach((m, i) => {
      const want = reference.models![i]!;
      want.dmus.forEach((d, j) => {
        const got = m.dmus[j]!;
        const label = `${want.model}, DMU ${d.name}`;
        expect(got.efficiency, label).toBe(d.efficiency === undefined ? undefined : num(d.efficiency));
        expect(got.lambdas, `${label} lambdas`).toEqual(record(d.lambdas));
        expect(got.inputDuals, `${label} input duals`).toEqual(record(d.inputDuals));
        expect(got.outputDuals, `${label} output duals`).toEqual(record(d.outputDuals));
        expect(got.vrsDual, `${label} VRS dual`).toBe(d.vrsDual === undefined ? undefined : num(d.vrsDual));
      });
    });
  });
});

/** Data of an error case: its small csv file, or the page181 data of another case. */
function errorCaseData(name: string): DeaData | undefined {
  const file = caseDataFile(name);
  if (file.startsWith('../data/')) return readSmallCsv(file);
  if (file === '<pyDEA>/tests/dataFromDEAbook_page181.xlsx') return referenceData(loadReference('env_rts_page181'));
  return undefined;
}

/**
 * Error cases about reading the data file: pyDEA's CLI crashes with a Python
 * error on an empty or text cell, and webDEA shows a clear message instead
 * (project plan; docs/differences.md). tests/io-read.test.ts covers them.
 */
const READING_ERRORS = new Set(['error_empty_cell', 'error_text_cell']);

/**
 * Error cases where webDEA's message is clearer than pyDEA's, as the user
 * asked (project plan; docs/differences.md).
 */
const CLEARER_MESSAGES: Record<string, string> = {
  // pyDEA: "Cannot multiply variables with NaN/inf values"
  error_nan_cell: 'DMU <B> has the value nan for category <I1>. Values must be finite numbers',
};

describe.each(errorCases.filter((c) => !READING_ERRORS.has(c)))('%s', (name) => {
  const reference = loadReference(name);
  test(name in CLEARER_MESSAGES ? 'stops with a clearer message than pyDEA\'s' : "stops with pyDEA's message", () => {
    const data = errorCaseData(name)!;
    let error: unknown;
    try {
      runDea(highs, data, reference.parameters);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DeaError);
    if (name in CLEARER_MESSAGES) {
      expect(reference.errors[0]).toBe('Cannot multiply variables with NaN/inf values');
      expect((error as Error).message).toBe(CLEARER_MESSAGES[name]);
    } else expect(sortSetItems((error as Error).message)).toBe(sortSetItems(reference.errors[0]!));
  });
});

/**
 * A message with the items of every Python set in it ({'a', 'b'}) sorted:
 * pyDEA prints sets of categories in hash order, and an equivalent message
 * lists the same items (docs/differences.md).
 */
function sortSetItems(message: string): string {
  return message.replace(/\{('[^']*'(?:, '[^']*')*)\}/g, (_, items: string) => `{${items.split(', ').sort().join(', ')}}`);
}
