/**
 * webDEA's runs against pyDEA's, for every case of the reference set
 * (tests/reference, pyDEA b3d7870, PYTHONHASHSEED=0).
 *
 * - Statuses, efficiency scores (within 1e-9), efficiency flags,
 *   returns-to-scale labels, peel-the-onion ranks and numerical warnings
 *   must match.
 * - Lambdas and duals are compared exactly where webDEA builds the same LP
 *   as pyDEA (EXACT below); elsewhere pyDEA's LP depends on Python's string
 *   hashing and they are judged by tests/validity.test.ts.
 * - Cases with missing values are run from their data file. The DMUs left
 *   out, the dummy values and pyDEA's warnings must match too.
 * - Error cases must stop with pyDEA's message.
 * - The page runs with the categories in the parameters' order, not pyDEA's
 *   hash order. With that order too, statuses, scores, labels, ranks and
 *   warnings must match pyDEA's.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { DeaError, runDea } from '../src/core/index.ts';
import type { SourceData, DmuOutcome, ModelOutcome, RunOutcome } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import {
  caseDataFile,
  categoryOrder,
  hasMissingValues,
  loadReference,
  num,
  readSmallCsv,
  referenceCases,
  referenceData,
  STATUS,
} from './reference.ts';
import { caseInput } from './io-reference.ts';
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

const caseData = async (name: string, reference: Reference): Promise<SourceData> =>
  hasMissingValues(name) ? (await caseInput(name)).data : referenceData(reference);

const runs = new Map<string, RunOutcome>();
async function runCase(name: string, reference: Reference): Promise<RunOutcome> {
  let result = runs.get(name);
  if (!result) {
    result = runDea(highs, await caseData(name, reference), reference.parameters, { categoryOrder: categoryOrder(reference) });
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

  test('statuses, scores, labels, ranks and warnings match pyDEA', async () => {
    const result = await runCase(name, reference);
    expect(result.errors).toEqual(reference.errors);
    expect(result.models.map((m) => m.model)).toEqual(reference.models!.map((m) => m.model));
    result.models.forEach((m, i) => compareModel(m, reference.models![i]!));
  });

  test("with the parameters' category order (as the page runs), statuses, scores, labels, ranks and warnings match pyDEA", async () => {
    const result = runDea(highs, await caseData(name, reference), reference.parameters);
    expect(result.errors).toEqual(reference.errors);
    expect(result.models.map((m) => m.model)).toEqual(reference.models!.map((m) => m.model));
    result.models.forEach((m, i) => compareModel(m, reference.models![i]!));
  });

  test("the models use pyDEA's data, and leave out the same DMUs with the same warnings", async () => {
    const result = await runCase(name, reference);
    expect(result.data).toEqual(referenceData(reference));
    expect(result.leftOut.map((d) => [d.name, d.categories])).toEqual((reference.leftOutDmus ?? []).map(([d, cs]) => [String(d), cs.map(String)]));
    expect(result.warnings).toEqual(reference.warnings);
  });

  test.runIf(EXACT.has(name))('lambdas and duals are identical to pyDEA', async () => {
    const result = await runCase(name, reference);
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
function errorCaseData(name: string): SourceData | undefined {
  const file = caseDataFile(name);
  if (file.startsWith('../data/')) return readSmallCsv(file);
  if (file === '<pyDEA>/tests/dataFromDEAbook_page181.xlsx') return referenceData(loadReference('env_rts_page181'));
  return undefined;
}

/**
 * An error in reading the data file, covered by tests/io-read.test.ts:
 * webDEA also names the row of a text cell (docs/differences.md).
 */
const READING_ERRORS = new Set(['error_text_cell']);

describe.each(errorCases.filter((c) => !READING_ERRORS.has(c)))('%s', (name) => {
  const reference = loadReference(name);
  test("stops with pyDEA's message", async () => {
    let error: unknown;
    try {
      // name problems are found on reading, with the file's rows
      const data = name === 'error_duplicate_names' ? (await caseInput(name)).data : errorCaseData(name)!;
      runDea(highs, data, reference.parameters);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DeaError);
    expect(sortSetItems((error as Error).message)).toBe(sortSetItems(reference.errors[0]!));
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
