/**
 * Validity checks of multiplier weights and lambdas on the reference cases.
 *
 * pyDEA creates the DMU rows of a multiplier LP in Python's set order, which
 * follows PYTHONHASHSEED, so where the LP has several optimal solutions its
 * weights cannot be reproduced exactly (docs/differences.md). They are judged
 * by checkMultiplierWeights instead: feasible for the model as pyDEA defines
 * it, giving the reported score (which tests/reference-models.test.ts
 * compares with pyDEA's), and complementary with the lambdas.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { checkMultiplierWeights, runDea } from '../src/core/index.ts';
import type { Bound, CategoryBound, DeaData, ModelOutcome, MultiplierCheckModel, RatioBound } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import { caseInput } from './io-reference.ts';
import { categoryOrder, hasMissingValues, loadReference, referenceCases, referenceData } from './reference.ts';

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
});

const multiplierCases = referenceCases().filter((c) => c.startsWith('multi_'));

function checkModel(model: ModelOutcome): MultiplierCheckModel {
  const { spec } = model;
  const categoryBounds = (bounds: Bound[]): CategoryBound[] =>
    bounds.map((b) => {
      if (b.key.kind !== 'category') throw new Error('expected a category bound');
      return { category: b.key.category, lower: b.lower, upper: b.upper };
    });
  const ratioBounds: RatioBound[] = spec.priceRatioBounds.map((b) => {
    if (b.key.kind !== 'ratio') throw new Error('expected a ratio bound');
    return { numerator: b.key.numerator, denominator: b.key.denominator, lower: b.lower, upper: b.upper };
  });
  if (spec.orientation === 'non') throw new Error('multiplier models are oriented');
  return {
    orientation: spec.orientation,
    returnsToScale: spec.rts,
    inputs: spec.inputs,
    outputs: spec.outputs,
    nonDiscretionary: spec.nonDiscretionary,
    weaklyDisposable: spec.weaklyDisposable,
    absBounds: categoryBounds(spec.absBounds),
    virtualBounds: categoryBounds(spec.virtualBounds),
    priceRatioBounds: ratioBounds,
    tolerance: spec.tolerance,
  };
}

/**
 * The DMUs whose rows are in the LP of a DMU: all DMUs, those of the same or
 * a lower level of the categorical category (pyDEA compares int() of the
 * values), without the DMU itself under super efficiency.
 */
function referenceSet(data: DeaData, model: ModelOutcome, dmu: number): number[] {
  const { spec } = model;
  let members = data.dmus.map((_, j) => j);
  if (spec.categorical !== null) {
    const column = data.categories.indexOf(spec.categorical);
    const level = (j: number) => Math.trunc(data.values[j]![column]!);
    members = members.filter((j) => level(j) <= level(dmu));
  }
  if (spec.superEfficiency) members = members.filter((j) => j !== dmu);
  return members;
}

describe.each(multiplierCases)('%s', (name) => {
  // pyDEA's seed-0 category order, and the parameters' order the page runs with
  test.each(['pyDEA', 'parameters'])("weights and lambdas pass the validity checks (%s' category order)", async (order) => {
    const reference = loadReference(name);
    const source = hasMissingValues(name) ? (await caseInput(name)).data : referenceData(reference);
    const result = runDea(highs, source, reference.parameters, order === 'pyDEA' ? { categoryOrder: categoryOrder(reference) } : {});
    const { data } = result;
    let checked = 0;
    for (const model of result.models) {
      const definition = checkModel(model);
      model.dmus.forEach((d, j) => {
        if (d.status !== 'optimal' || d.efficiency === undefined) return;
        const issues = checkMultiplierWeights(data, definition, j, referenceSet(data, model, j), {
          efficiency: d.efficiency,
          inputDuals: d.inputDuals ?? {},
          outputDuals: d.outputDuals ?? {},
          ...(d.vrsDual !== undefined ? { vrsDual: d.vrsDual } : {}),
          lambdas: d.lambdas ?? {},
        });
        expect(issues, `${model.model}, DMU ${d.name}`).toEqual([]);
        checked++;
      });
    }
    expect(checked).toBeGreaterThan(0);
  });
});

test('weights that break a restriction with a bound of 0 are reported', () => {
  // A: 0.5 x1 + 0 x2 = 1 and u y = 1, so only the restrictions on x1 are broken
  const data: DeaData = { dmus: ['A'], categories: ['x1', 'x2', 'y'], values: [[2, 1, 1]] };
  const upper = { lower: null, upper: 0 };
  const model: MultiplierCheckModel = {
    orientation: 'input',
    returnsToScale: 'CRS',
    inputs: ['x1', 'x2'],
    outputs: ['y'],
    nonDiscretionary: new Set(),
    weaklyDisposable: new Set(),
    absBounds: [{ category: 'x1', ...upper }],
    virtualBounds: [{ category: 'x1', ...upper }],
    priceRatioBounds: [{ numerator: 'x1', denominator: 'x2', ...upper }],
    tolerance: 0,
  };
  const result = { efficiency: 1, inputDuals: { x1: 0.5, x2: 0 }, outputDuals: { y: 1 }, lambdas: { A: 1 } };
  expect(checkMultiplierWeights(data, model, 0, [0], result).map((i) => i.check)).toEqual(['absolute x1 <= 0', 'virtual x1 <= 0', 'ratio x1/x2 <= 0']);
});

test('a weight above 0 on an input the DMU has no value for is reported', () => {
  // 3 is the dummy value of B's x2, which is left out: 0.5 x1 = 1 and u y = 1
  const data: DeaData = { dmus: ['A', 'B'], categories: ['x1', 'x2', 'y'], values: [[4, 3, 1], [2, 3, 1]], missing: [[1, 'x2']] };
  const model: MultiplierCheckModel = {
    orientation: 'input',
    returnsToScale: 'CRS',
    inputs: ['x1', 'x2'],
    outputs: ['y'],
    nonDiscretionary: new Set(),
    weaklyDisposable: new Set(),
    absBounds: [],
    virtualBounds: [],
    priceRatioBounds: [],
    tolerance: 0.01,
  };
  const checksWith = (x2: number) =>
    checkMultiplierWeights(data, model, 1, [0, 1], { efficiency: 1, inputDuals: { x1: 0.5, x2 }, outputDuals: { y: 1 }, lambdas: { B: 1 } }).map((i) => i.check);
  expect(checksWith(0)).toEqual([]);
  expect(checksWith(0.01)).toEqual(['weight of x2, which the DMU lacks, is 0']);
});
