/**
 * webDEA's radial models against pyDEA's results (tests/reference, written by
 * scripts/make_fixtures.py from pyDEA's HEAD with PYTHONHASHSEED=0).
 *
 * Efficiency scores and LP statuses must match. Weights and lambdas are not
 * unique for degenerate LPs, so they are judged by validity checks. For the
 * envelopment form webDEA builds the same LP as pyDEA, so with pyDEA's
 * category order its lambdas and duals are expected to match exactly too.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { checkRadialResult, emptyParameters, runDea, solveEnvelopment, solveMultiplier } from '../src/core/index.ts';
import type { ModelResult } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import { loadFixture, pyDEAResult, specOf } from './fixtures.ts';
import type { Fixture, FixtureModel } from './fixtures.ts';

const SCORE_TOLERANCE = 1e-9;
const CASES = ['env_page181', 'multi_page181', 'multi_issue2', 'multi_issue2_weak', 'env_book1', 'multi_book1'];

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
});

function solve(form: 'env' | 'multi', ...args: Parameters<typeof solveEnvelopment> extends [unknown, ...infer R] ? R : never): ModelResult {
  return form === 'env' ? solveEnvelopment(highs, ...args) : solveMultiplier(highs, ...args);
}

describe.each(CASES)('%s', (name) => {
  const fixture = loadFixture(name);
  const weak = fixture.parameters.WEAKLY_DISPOSAL_CATEGORIES !== '';
  describe.each(fixture.models.map((m) => [m.model, m] as const))('%s', (_, model) => {
    test('scores and statuses match pyDEA', () => {
      // the simple radial models have no options; weakly disposable categories go through runDea
      const result = weak ? runWithOptions(fixture, model) : solve(model.form, fixture.data, specOf(fixture, model));
      const reference = pyDEAResult(fixture, model);
      expect(Object.keys(result.dmus).sort()).toEqual(Object.keys(reference.dmus).sort());
      for (const [dmu, ref] of Object.entries(reference.dmus)) {
        const got = result.dmus[dmu]!;
        expect(got.status, dmu).toBe(ref.status);
        if (ref.efficiency !== undefined) {
          expect(Math.abs(got.efficiency! - ref.efficiency), dmu).toBeLessThanOrEqual(SCORE_TOLERANCE);
        }
      }
    });

    // checkRadialResult assumes strongly disposable categories; tests/validity.test.ts covers weak ones
    test.skipIf(weak)('weights and lambdas pass the validity checks', () => {
      for (const pyDEAOrder of [true, false]) {
        const result = solve(model.form, fixture.data, specOf(fixture, model, pyDEAOrder));
        expect(checkRadialResult(fixture.data, result)).toEqual([]);
      }
    });

    test("pyDEA's own results pass the validity checks", () => {
      if (weak) return; // the checks assume all categories are strongly disposable
      expect(checkRadialResult(fixture.data, pyDEAResult(fixture, model))).toEqual([]);
    });

    test.runIf(model.form === 'env')('envelopment lambdas and duals are identical to pyDEA', () => {
      const result = solve(model.form, fixture.data, specOf(fixture, model));
      const reference = pyDEAResult(fixture, model);
      for (const [dmu, ref] of Object.entries(reference.dmus)) {
        const got = result.dmus[dmu]!;
        expect(got.efficiency, dmu).toBe(ref.efficiency);
        expect(got.lambdas, dmu).toEqual(ref.lambdas);
        expect(got.inputDuals, dmu).toEqual(ref.inputDuals);
        expect(got.outputDuals, dmu).toEqual(ref.outputDuals);
        if (ref.vrsDual !== undefined) expect(got.vrsDual, dmu).toBe(ref.vrsDual);
      }
    });
  });
});

/** A fixture model solved with runDea and all of the fixture's parameters, as a ModelResult. */
function runWithOptions(fixture: Fixture, model: FixtureModel): ModelResult {
  const outcome = runDea(highs, fixture.data, { ...emptyParameters(), ...fixture.parameters }, { categoryOrder: fixture.pyDEACategoryOrder });
  const found = outcome.models.find((m) => m.model === model.model);
  if (!found) throw new Error(`runDea did not solve ${model.model}`);
  const dmus: ModelResult['dmus'] = {};
  for (const d of found.dmus) dmus[d.name] = { status: d.status === 'notSolved' ? 'error' : d.status, efficiency: d.efficiency };
  return { spec: specOf(fixture, model), form: model.form === 'env' ? 'envelopment' : 'multiplier', dmus };
}
