/**
 * Errors pyDEA reports that no reference case covers. The expected messages
 * were checked by running pyDEA's CLI (3fee3af) on the same data and
 * parameters.
 */
import { beforeAll, expect, test } from 'vitest';
import { DeaError, makeParameters, runDea } from '../src/core/index.ts';
import type { DeaData } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
});

const data: DeaData = {
  dmus: ['A', 'B', 'C'],
  categories: ['I1', 'O1'],
  values: [
    [2, 3],
    [1, 0],
    [3, 5],
  ],
};

function errorOf(parameters: Record<string, string>): unknown {
  try {
    runDea(highs, data, makeParameters({ INPUT_CATEGORIES: 'I1', OUTPUT_CATEGORIES: 'O1', RETURN_TO_SCALE: 'CRS', ORIENTATION: 'input', ...parameters }));
  } catch (error) {
    return error;
  }
  return undefined;
}

test('a virtual weight restriction on a category with a zero value stops an envelopment run', () => {
  const error = errorOf({ DEA_FORM: 'env', VIRTUAL_WEIGHT_RESTRICTIONS: 'O1 >= 0.1' });
  expect(error).toBeInstanceOf(DeaError);
  expect((error as Error).message).toBe('float division by zero');
});

test('the multiplier form needs a tolerance', () => {
  const error = errorOf({ DEA_FORM: 'multi', MULTIPLIER_MODEL_TOLERANCE: '' });
  expect(error).toBeInstanceOf(DeaError);
  expect((error as Error).message).toBe("could not convert string to float: ''");
});
