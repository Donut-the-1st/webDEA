/**
 * A run of 1,500 DMUs, the size the page must handle (project plan), on the
 * synthetic data of tests/large-data.ts, as the page runs it (the categories
 * in the parameters' order).
 *
 * In the parameters' order a few degenerate LPs give other optimal duals
 * than pyDEA's (docs/research/phase6/README.md). Those can't be compared with
 * pyDEA's, so every DMU's weights and lambdas must pass the validity checks
 * here, and the two forms must give the same scores (LP duality).
 *
 * With pyDEA 3fee3af six envelopment results were wrong (pyDEA fork issue
 * 13): the "optimal" solution had a tiny negative dual on a category with
 * large values, and its score was not optimal. pyDEA b3d7870 checks every
 * solution (certificateMeasures) and re-solves with stricter options when
 * the check fails; webDEA does the same, and every result passes.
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

  test('envelopment duals and lambdas pass the validity checks', () => {
    for (const model of envelopment.models) {
      const issues = checkRadialResult(data, {
        spec: { orientation: model.orientation as 'input' | 'output', returnsToScale: model.returnsToScale, inputs: model.spec.inputs, outputs: model.spec.outputs },
        form: 'envelopment',
        dmus: Object.fromEntries(model.dmus.map((d) => [d.name, { ...d, status: d.status === 'notSolved' ? 'unknown' : d.status }])),
      });
      expect(issues, model.model).toEqual([]);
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

  test('the envelopment and multiplier forms give the same scores', () => {
    envelopment.models.forEach((model, i) => {
      const different: string[] = [];
      model.dmus.forEach((d, j) => {
        const other = multiplier.models[i]!.dmus[j]!;
        if (!(Math.abs(d.efficiency! - other.efficiency!) <= SCORE_TOLERANCE)) different.push(d.name);
      });
      expect(different, model.model).toEqual([]);
    });
  });
});
