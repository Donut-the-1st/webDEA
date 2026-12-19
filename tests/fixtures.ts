/** Reference results written by scripts/make_fixtures.py from pyDEA. */
import fs from 'node:fs';
import path from 'node:path';
import type { DeaData, DmuResult, ModelResult, RadialModelSpec } from '../src/core/index.ts';
import type { LpStatus } from '../src/solver/index.ts';

type Num = number | 'inf' | '-inf';

interface FixtureDmu {
  status: number;
  efficiency?: Num;
  lambdas?: Record<string, Num>;
  inputDuals?: Record<string, Num>;
  outputDuals?: Record<string, Num>;
  vrsDual?: Num;
}

export interface FixtureModel {
  model: string;
  orientation: 'input' | 'output';
  returnsToScale: 'CRS' | 'VRS';
  form: 'env' | 'multi';
  dmus: Record<string, FixtureDmu>;
}

export interface Fixture {
  source: string;
  parameters: Record<string, string>;
  data: DeaData;
  pyDEACategoryOrder: { inputs: string[]; outputs: string[] };
  models: FixtureModel[];
}

const num = (v: Num): number => (v === 'inf' ? Infinity : v === '-inf' ? -Infinity : v);
const record = (r: Record<string, Num> | undefined) =>
  r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, num(v)]));

// pyDEA's LP status codes (pyDEA/core/utils/lp_utils.py)
const STATUS: Record<number, LpStatus> = { 1: 'optimal', [-1]: 'infeasible', [-2]: 'unbounded', [-100]: 'infeasibleOrUnbounded' };

export function loadFixture(name: string): Fixture {
  const fixture: Fixture = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'reference', `${name}.json`), 'utf8'));
  fixture.data.dmus = fixture.data.dmus.map(String); // older fixtures kept numeric names
  return fixture;
}

/** Model spec of a fixture model; with pyDEAOrder, categories in pyDEA's (hash) order. */
export function specOf(fixture: Fixture, model: FixtureModel, pyDEAOrder = true): RadialModelSpec {
  const split = (s: string) => s.split(';').map((x) => x.trim()).filter(Boolean);
  return {
    orientation: model.orientation,
    returnsToScale: model.returnsToScale,
    inputs: pyDEAOrder ? fixture.pyDEACategoryOrder.inputs : split(fixture.parameters.INPUT_CATEGORIES!),
    outputs: pyDEAOrder ? fixture.pyDEACategoryOrder.outputs : split(fixture.parameters.OUTPUT_CATEGORIES!),
  };
}

/** pyDEA's result of a fixture model in webDEA's result type. */
export function pyDEAResult(fixture: Fixture, model: FixtureModel): ModelResult {
  const dmus: Record<string, DmuResult> = {};
  for (const [name, d] of Object.entries(model.dmus)) {
    dmus[name] = {
      status: STATUS[d.status] ?? 'error',
      efficiency: d.efficiency === undefined ? undefined : num(d.efficiency),
      lambdas: record(d.lambdas),
      inputDuals: record(d.inputDuals),
      outputDuals: record(d.outputDuals),
      vrsDual: d.vrsDual === undefined ? undefined : num(d.vrsDual),
    };
  }
  return { spec: specOf(fixture, model), form: model.form === 'env' ? 'envelopment' : 'multiplier', dmus };
}
