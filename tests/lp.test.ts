/** The HiGHS wrapper: statuses, dual signs, model reuse and memory. */
import { beforeAll, describe, expect, test } from 'vitest';
import { solveEnvelopment } from '../src/core/index.ts';
import type { RadialModelSpec } from '../src/core/index.ts';
import { createHighs, ReusableLp } from '../src/solver/index.ts';
import { LpProblem } from '../src/solver/problem.ts';
import type { Highs, LpInput } from '../src/solver/index.ts';
import { loadFixture, specOf } from './fixtures.ts';

let highs: Highs;
beforeAll(async () => {
  highs = await createHighs();
});

const solveOnce = (lp: LpInput) => {
  using model = new ReusableLp(highs, lp);
  return model.solve();
};

describe('statuses', () => {
  test('optimal', () => {
    const s = solveOnce({ sense: 'minimize', cost: [1, 1], colLower: [0, 0], colUpper: [Infinity, Infinity],
      rows: [{ lower: 1, upper: Infinity, cols: [0, 1], values: [1, 1] }] });
    expect(s.status).toBe('optimal');
    expect(s.objective).toBe(1);
  });
  test('infeasible', () => {
    const s = solveOnce({ sense: 'minimize', cost: [1], colLower: [0], colUpper: [Infinity],
      rows: [{ lower: 2, upper: Infinity, cols: [0], values: [1] }, { lower: -Infinity, upper: 1, cols: [0], values: [1] }] });
    expect(s.status).toBe('infeasible');
  });
  test('error: HiGHS fails to solve an LP with a cost it treats as infinite', () => {
    // pyDEA gets "Not solved: solver error" for such an LP; its run now refuses bounds of 1e20 or more first
    const s = solveOnce({ sense: 'maximize', cost: [1e25], colLower: [0], colUpper: [Infinity],
      rows: [{ lower: -Infinity, upper: 1, cols: [0], values: [1] }] });
    expect(s.status).toBe('error');
  });
  test('unbounded', () => {
    const s = solveOnce({ sense: 'maximize', cost: [1, 0], colLower: [0, 0], colUpper: [Infinity, Infinity],
      rows: [{ lower: -Infinity, upper: 1, cols: [0, 1], values: [1, -1] }] });
    expect(s.status).toBe('unbounded');
  });
});

test('row duals of a maximisation problem are flipped back to the minimisation convention', () => {
  const rows = [
    { lower: -Infinity, upper: 4, cols: [0, 1], values: [1, 1] },
    { lower: -Infinity, upper: 6, cols: [0, 1], values: [1, 3] },
  ];
  const max = solveOnce({ sense: 'maximize', cost: [3, 2], colLower: [0, 0], colUpper: [Infinity, Infinity], rows });
  const min = solveOnce({ sense: 'minimize', cost: [-3, -2], colLower: [0, 0], colUpper: [Infinity, Infinity], rows });
  expect(max.objective).toBe(12);
  expect(min.objective).toBe(-12);
  // pyDEA's _DEASolver: the max problem is solved as min -f, and its duals are negated
  expect(Array.from(max.rowDual)).toEqual(Array.from(min.rowDual, (d) => -d));
  expect(max.rowDual[0]).toBe(3);
});

test('edits are applied to the kept model and solved from the last basis', () => {
  using lp = new ReusableLp(highs, { sense: 'minimize', cost: [1, 2], colLower: [0, 0], colUpper: [Infinity, Infinity],
    rows: [{ lower: 1, upper: Infinity, cols: [0, 1], values: [1, 1] }] });
  expect(lp.solve()).toMatchObject({ status: 'optimal', objective: 1, reused: false });
  lp.setCost(0, 3);
  expect(lp.solve()).toMatchObject({ status: 'optimal', objective: 2, reused: true });
  lp.setRowBounds(0, 2, Infinity);
  lp.setCoefficient(0, 1, 2);
  expect(lp.solve()).toMatchObject({ status: 'optimal', objective: 2, reused: true });
  expect(lp.counts).toMatchObject({ solves: 3, reused: 2, rejected: 0 });
});

test('variable bounds are changed in the kept model, and count in its certificate', () => {
  using lp = new ReusableLp(highs, { sense: 'maximize', cost: [2, 1], colLower: [0, 0], colUpper: [Infinity, Infinity],
    rows: [{ lower: -Infinity, upper: 4, cols: [0, 1], values: [1, 1] }] });
  expect(lp.solve()).toMatchObject({ objective: 8, reused: false });
  for (const [upper, objective] of [[0, 4], [1, 5], [Infinity, 8]] as const) {
    lp.setColBounds(0, 0, upper);
    const hot = lp.solve();
    expect(hot).toMatchObject({ status: 'optimal', objective, reused: true });
    using fresh = new ReusableLp(highs, { sense: 'maximize', cost: [2, 1], colLower: [0, 0], colUpper: [upper, Infinity],
      rows: [{ lower: -Infinity, upper: 4, cols: [0, 1], values: [1, 1] }] });
    expect(Array.from(fresh.solve().colValue)).toEqual(Array.from(hot.colValue));
  }
  expect(lp.counts).toMatchObject({ solves: 4, reused: 3, rejected: 0 });
});

test('LpProblem passes bound changes on, and keeps rows in the order PuLP does', () => {
  using p = new LpProblem(highs, 'p', 'maximize');
  const x = p.addVariable('x', 0, null);
  const y = p.addVariable('y', 0, null);
  p.setObjective([[x, 2], [y, 1]]);
  const row = p.addConstraint('row', [[x, 1], [y, 1]], 'LE', 4);
  p.solve(undefined, true);
  p.setBounds(x, 0, 1);
  expect(p.solve(undefined, true)).toBe('optimal');
  expect([x.value, y.value]).toEqual([1, 3]);
  expect(p.counts).toMatchObject({ solves: 2, reused: 1 });
  // PuLP 4 removes an entry set to 0; a value set later goes to the end of the row
  p.setCoefficient(row, x, 0);
  expect([...row.entries.keys()]).toEqual([y.id]);
  p.setCoefficient(row, x, 1);
  expect([...row.entries.keys()]).toEqual([y.id, x.id]);
});

test('Wasm memory stays flat over thousands of solves', () => {
  const fixture = loadFixture('env_page181');
  const spec = specOf(fixture, fixture.models[0]!);
  solveEnvelopment(highs, fixture.data, spec); // let the heap reach its working size
  const before = highs.memoryBytes;
  for (let k = 0; k < 300; k++) solveEnvelopment(highs, fixture.data, spec); // 4,200 LP solves, 300 models
  expect(highs.memoryBytes).toBe(before);
});

test('data with duplicate DMU names is refused', () => {
  const data = { dmus: ['A', 'A'], categories: ['x', 'y'], values: [[1, 1], [2, 1]] };
  const spec: RadialModelSpec = { orientation: 'input', returnsToScale: 'CRS', inputs: ['x'], outputs: ['y'] };
  expect(() => solveEnvelopment(highs, data, spec)).toThrow('Some DMUs have the same name: A');
});
