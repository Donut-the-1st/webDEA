/**
 * Checks that the reference set in tests/reference (written by
 * scripts/make_reference.py) is complete and consistent, so that later
 * phases can rely on it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { isErrorCase } from './reference.ts';

const ROOT = path.join(import.meta.dirname, 'reference');
const PYDEA_COMMIT = '6c6e6cf7e6c468fac4060eeee367ce1762c5c956';
const PARAMETER_NAMES = [
  'DATA_FILE', 'INPUT_CATEGORIES', 'OUTPUT_CATEGORIES', 'DEA_FORM', 'RETURN_TO_SCALE', 'ORIENTATION',
  'NON_DISCRETIONARY_CATEGORIES', 'WEAKLY_DISPOSAL_CATEGORIES', 'USE_SUPER_EFFICIENCY',
  'ABS_WEIGHT_RESTRICTIONS', 'VIRTUAL_WEIGHT_RESTRICTIONS', 'PRICE_RATIO_RESTRICTIONS', 'MAXIMIZE_SLACKS',
  'MULTIPLIER_MODEL_TOLERANCE', 'OUTPUT_FILE', 'CATEGORICAL_CATEGORY', 'PEEL_THE_ONION', 'MODEL_TYPE',
  'MISSING_VALUES',
];

interface ReferenceDmu {
  name: string | number;
  status: number;
  efficiency?: number | string;
}

interface ReferenceModel {
  model: string;
  measure: 'radial' | 'SBM';
  orientation: 'input' | 'output' | 'non';
  returnsToScale: 'CRS' | 'VRS' | 'NIRS' | 'NDRS';
  phase: 1 | 2;
  dmus: ReferenceDmu[];
}

interface Reference {
  format: number;
  source: string;
  pythonHashSeed: string;
  case: string;
  parameters: Record<string, string>;
  errors: string[];
  warnings: string[];
  leftOutDmus?: [string | number, (string | number)[]][];
  missingValues?: [string | number, string | number][];
  crash: { type: string; message: string } | null;
  data?: { dmus: (string | number)[]; categories: (string | number)[]; values: number[][] };
  models?: ReferenceModel[];
}

const cases = fs
  .readdirSync(path.join(ROOT, 'cases'))
  .filter((file) => file.endsWith('.txt'))
  .map((file) => file.slice(0, -'.txt'.length))
  .sort();

test('the reference set has cases', () => {
  expect(cases.length).toBeGreaterThan(0);
});

describe.each(cases)('%s', (name) => {
  const dir = path.join(ROOT, 'pydea', name);
  const reference: Reference = JSON.parse(fs.readFileSync(path.join(dir, 'reference.json'), 'utf8'));

  test('comes from the agreed pyDEA commit and hash seed', () => {
    expect(reference.format).toBe(3);
    expect(reference.source).toBe(`pyDEA ${PYDEA_COMMIT}`);
    expect(reference.pythonHashSeed).toBe('0');
    expect(reference.case).toBe(name);
    expect(Object.keys(reference.parameters)).toEqual(PARAMETER_NAMES);
  });

  if (isErrorCase(name)) {
    test('pyDEA rejected it and solved nothing', () => {
      expect(reference.errors.length + (reference.crash ? 1 : 0)).toBe(1);
      expect(reference.models).toBeUndefined();
      expect(fs.existsSync(path.join(dir, 'result.xlsx'))).toBe(false);
    });
    return;
  }

  test('pyDEA solved it without errors', () => {
    // a peel the onion that stops early is reported after the run, which still writes its files
    const peelStopped = (e: string) => e.split('\n').every((line) => line.startsWith('Peel the onion stopped early because'));
    if (name.includes('_peel_') && name.includes('_negative_')) expect(reference.errors.length === 1 && peelStopped(reference.errors[0]!)).toBe(true);
    else expect(reference.errors).toEqual([]);
    if (name.includes('_missing_')) {
      // one warning for the DMUs left out, one for the dummy values
      const handled = [reference.leftOutDmus!, reference.missingValues ?? []].filter((list) => list.length);
      expect(handled.length).toBeGreaterThan(0);
      expect(reference.warnings).toHaveLength(handled.length);
    } else {
      expect(reference.warnings).toEqual([]);
      expect(reference.leftOutDmus).toEqual([]);
      expect(reference.missingValues).toBeUndefined();
    }
    expect(reference.crash).toBeNull();
    expect(reference.models?.length).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(dir, 'result.xlsx'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'result', 'EfficiencyScores.csv'))).toBe(true);
  });

  test('every model has every DMU, in file order, with a score when optimal', () => {
    const data = reference.data!;
    expect(data.values).toHaveLength(data.dmus.length);
    for (const row of data.values) expect(row).toHaveLength(data.categories.length);
    for (const model of reference.models!) {
      expect(model.dmus.map((dmu) => dmu.name)).toEqual(data.dmus);
      for (const dmu of model.dmus) {
        if (dmu.status === 1) expect(typeof dmu.efficiency).toBe('number');
      }
    }
  });
});
