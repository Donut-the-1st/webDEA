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
import { checkRadialResult, solveEnvelopment, solveMultiplier } from '../src/core/index.ts';
import type { ModelResult } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import { loadFixture, pyDEAResult, specOf } from './fixtures.ts';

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
    // weakly disposable categories are not ported yet (phase 2)
    test.skipIf(weak)('scores and statuses match pyDEA', () => {
      const result = solve(model.form, fixture.data, specOf(fixture, model));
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
