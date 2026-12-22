/**
 * A run of 1,500 DMUs, the size the page must handle (project plan), on the
 * synthetic data of tests/large-data.ts, as the page runs it (the categories
 * in the parameters' order).
 *
 * On this data pyDEA's results (pyDEA 3fee3af, seed 0) and webDEA's run in
 * pyDEA's category order are bit-identical, and in the parameters' order the
 * scores match within 1e-10 while a few degenerate LPs give other optimal
 * duals (docs/research/phase6/README.md). Those can't be compared with
 * pyDEA's, so every DMU's weights and lambdas must pass the validity checks
 * here, and the two forms must give the same scores (LP duality).
 *
 * Known problem, shared with pyDEA (pyDEA fork issue 13): for six results
 * the envelopment LP's "optimal" solution has a tiny negative dual on a
 * category with large values, and its score is not optimal (the multiplier
 * form's score is, certified in exact arithmetic). KNOWN_ISSUE_13 lists
 * them, so that a fix shows up here.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { checkMultiplierWeights, checkRadialResult, makeParameters, runDea } from '../src/core/index.ts';
import type { DeaData, ModelOutcome, RunOutcome } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import { LARGE_HEADER, largeData } from './large-data.ts';

const SCORE_TOLERANCE = 1e-9;
const rows = largeData(1500);
const data: DeaData = { dmus: rows.map((r) => r[0]), categories: LARGE_HEADER.slice(1), values: rows.map((r) => r.slice(1) as number[]) };
const common = {
  INPUT_CATEGORIES: 'Labour; Capital; Energy',
  OUTPUT_CATEGORIES: 'Output; Quality',
  RETURN_TO_SCALE: 'CRS;VRS',
  MODEL_TYPE: 'radial',
};

let highs: Highs;
let envelopment: RunOutcome;
let multiplier: RunOutcome;
beforeAll(async () => {
  highs = await createHighs();
  envelopment = runDea(highs, data, makeParameters({ ...common, DEA_FORM: 'env', ORIENTATION: 'both' }));
  multiplier = runDea(highs, data, makeParameters({ ...common, DEA_FORM: 'multi', ORIENTATION: 'both', MULTIPLIER_MODEL_TOLERANCE: '0' }));
}, 300_000);

/** The envelopment results pyDEA and webDEA both get wrong (pyDEA fork issue 13), by model. */
const KNOWN_ISSUE_13: Record<string, string[]> = {
  'input orientation, CRS': ['D1484'],
  'output orientation, CRS': ['D1484'],
  'input orientation, VRS': ['D0384', 'D1237', 'D1247'],
  'output orientation, VRS': ['D0883'],
};

const solved = (model: ModelOutcome) => model.dmus.filter((d) => d.status === 'optimal' && d.efficiency !== undefined);

describe('1,500 DMUs', () => {
  test('every DMU is solved in every model', () => {
    expect(envelopment.models.map((m) => m.model)).toEqual(['input orientation, CRS', 'output orientation, CRS', 'input orientation, VRS', 'output orientation, VRS']);
    expect(multiplier.models.map((m) => m.model)).toEqual(envelopment.models.map((m) => m.model));
    for (const model of [...envelopment.models, ...multiplier.models]) expect(solved(model), model.model).toHaveLength(1500);
    // scores spread as the data is made: some efficient DMUs, most not
    const crs = envelopment.models[0]!.dmus.map((d) => d.efficiency!);
    expect(crs.filter((e) => e === 1).length).toBeGreaterThan(3);
    expect(crs.filter((e) => e < 0.9).length).toBeGreaterThan(1000);
  });

  test('envelopment duals and lambdas pass the validity checks, except the known problem', () => {
    for (const model of envelopment.models) {
      const issues = checkRadialResult(data, {
        spec: { orientation: model.orientation as 'input' | 'output', returnsToScale: model.returnsToScale, inputs: model.spec.inputs, outputs: model.spec.outputs },
        form: 'envelopment',
        dmus: Object.fromEntries(model.dmus.map((d) => [d.name, { ...d, status: d.status === 'notSolved' ? 'unknown' : d.status }])),
      });
      expect(issues.filter((i) => !KNOWN_ISSUE_13[model.model]!.includes(i.dmu)), model.model).toEqual([]);
      // each known result fails on the sign of a weight
      expect([...new Set(issues.map((i) => i.dmu))].sort(), model.model).toEqual(KNOWN_ISSUE_13[model.model]);
      expect(issues.every((i) => i.check.startsWith('weight sign')), model.model).toBe(true);
    }
  });

  test('multiplier weights pass the validity checks', () => {
    const everyone = data.dmus.map((_, j) => j);
    for (const model of multiplier.models) {
      const { spec } = model;
      model.dmus.forEach((d, j) => {
        const issues = checkMultiplierWeights(
          data,
          {
            orientation: spec.orientation as 'input' | 'output',
            returnsToScale: spec.rts,
            inputs: spec.inputs,
            outputs: spec.outputs,
            nonDiscretionary: spec.nonDiscretionary,
            weaklyDisposable: spec.weaklyDisposable,
            absBounds: [],
            virtualBounds: [],
            priceRatioBounds: [],
            tolerance: spec.tolerance,
          },
          j,
          everyone,
          { efficiency: d.efficiency!, inputDuals: d.inputDuals ?? {}, outputDuals: d.outputDuals ?? {}, ...(d.vrsDual !== undefined ? { vrsDual: d.vrsDual } : {}), lambdas: d.lambdas ?? {} },
        );
        expect(issues, `${model.model}, DMU ${d.name}`).toEqual([]);
      });
    }
  });

  test('the envelopment and multiplier forms give the same scores, except the known problem', () => {
    envelopment.models.forEach((model, i) => {
      const different: string[] = [];
      model.dmus.forEach((d, j) => {
        const other = multiplier.models[i]!.dmus[j]!;
        if (!(Math.abs(d.efficiency! - other.efficiency!) <= SCORE_TOLERANCE)) {
          different.push(d.name);
          // not optimal: theta too high (input), or phi too low and so its inverse, the score, too high (output)
          expect(d.efficiency!, `${model.model}, DMU ${d.name}`).toBeGreaterThan(other.efficiency!);
        }
      });
      expect(different, model.model).toEqual(KNOWN_ISSUE_13[model.model]);
    });
  });
});
