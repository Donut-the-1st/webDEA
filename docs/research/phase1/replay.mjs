// Replays the highspy calls captured from pyDEA in highs-js and compares results.
// usage: node replay.mjs capture.json [hot|fresh]
import fs from 'node:fs';
import loadHighs from 'highs';

const [file, mode = 'hot'] = process.argv.slice(2);
const cap = JSON.parse(fs.readFileSync(file, 'utf8'));
const highs = await loadHighs();
const num = (v) => v === 'inf' ? Infinity : v === '-inf' ? -Infinity : v;
const F = (a) => Float64Array.from(a.map(num));
const I = (a) => Int32Array.from(a);

const OPT_TYPES = {};
function setOpt(model, k, v) {
  if (k === 'threads') return;
  if (k === 'log_to_console') v = v === true || v === 'True' || v === 1;
  model.options.set(k, v);
}

let runs = 0, statusDiff = 0, basisDiff = 0, maxObj = 0, maxCol = 0, maxDual = 0, maxRedc = 0, iterDiff = 0;
let tJs = 0, tPy = 0;
const examples = [];
const t0 = performance.now();
for (const [ii, inst] of cap.instances.entries()) {
  let model = highs.createModel();
  model.options.set('output_flag', false);
  let ncol = 0, nrow = 0;
  const ops = inst.ops;
  // For 'fresh': rebuild a new model before every run with all ops so far.
  const history = [];
  const apply = (m, op) => {
    const [name, ...a] = op;
    switch (name) {
      case 'setOptionValue': setOpt(m, a[0], a[1]); break;
      case 'addCols': {
        const [n, cost, lo, up, nnz, starts, idx, vals] = a;
        m.addCols({ cost: F(cost), lower: F(lo), upper: F(up),
          matrix: { format: 'csc', numRows: m.getDimensions().numRows, numCols: n,
                    starts: I(nnz ? starts.concat([nnz]) : new Array(n + 1).fill(0)), indices: I(idx), values: F(vals) } });
        break; }
      case 'addRows': {
        const [n, lo, up, nnz, starts, idx, vals] = a;
        m.addRows({ lower: F(lo), upper: F(up),
          matrix: { format: 'csr', numRows: n, numCols: m.getDimensions().numCols,
                    starts: I(starts.concat([nnz])), indices: I(idx), values: F(vals) } });
        break; }
      case 'changeCoeff': m.changeCoefficient(a[0], a[1], num(a[2])); break;
      case 'changeRowsBounds': m.changeRowsBounds({ kind: 'set', indices: I(a[1]) }, F(a[2]), F(a[3])); break;
      case 'changeColsBounds': m.changeColsBounds({ kind: 'set', indices: I(a[1]) }, F(a[2]), F(a[3])); break;
      case 'changeColsCost': m.changeColsCost({ kind: 'set', indices: I(a[1]) }, F(a[2])); break;
      case 'changeObjectiveSense': m.changeObjectiveSense(a[0]); break;
      case 'changeObjectiveOffset': m.changeObjectiveOffset(num(a[0])); break;
      case 'clearSolver': m.clearSolver(); break;
      default: throw new Error('unhandled op ' + name);
    }
  };
  for (const op of ops) {
    if (op[0] !== 'run') {
      history.push(op);
      apply(model, op);
      continue;
    }
    const ref = op[1];
    let m = model;
    if (mode === 'fresh') {
      m = highs.createModel();
      m.options.set('output_flag', false);
      for (const h of history) apply(m, h);
    }
    const s = performance.now();
    m.run();
    tJs += performance.now() - s;
    tPy += ref.seconds * 1000;
    runs++;
    const st = m.getModelStatus();
    const info = m.info.get('simplex_iteration_count');
    if (st !== ref.modelStatus) { statusDiff++; examples.push({ ii, run: runs, js: st, py: ref.modelStatus }); }
    if (Number(info) !== ref.iterations) iterDiff++;
    if (st === 7) {
      const sol = m.getSolution();
      const b = m.getBasis();
      const obj = m.getObjectiveValue();
      const d = (x, y) => { let mx = 0; for (let k = 0; k < x.length; k++) mx = Math.max(mx, Math.abs(x[k] - num(y[k])) / (1 + Math.abs(num(y[k])))); return mx; };
      maxObj = Math.max(maxObj, Math.abs(obj - ref.objective) / (1 + Math.abs(ref.objective)));
      maxCol = Math.max(maxCol, d(sol.colValue, ref.colValue));
      maxDual = Math.max(maxDual, d(sol.rowDual, ref.rowDual));
      maxRedc = Math.max(maxRedc, d(sol.colDual, ref.colDual));
      let same = b.colStatus.length === ref.colStatus.length && b.rowStatus.length === ref.rowStatus.length;
      for (let k = 0; same && k < b.colStatus.length; k++) same = b.colStatus[k] === ref.colStatus[k];
      for (let k = 0; same && k < b.rowStatus.length; k++) same = b.rowStatus[k] === ref.rowStatus[k];
      if (!same) basisDiff++;
    }
    if (mode === 'fresh') m.dispose();
  }
  model.dispose();
}
const out = { file, mode, runs, statusDiff, basisDiff, iterDiff, maxRelDiff: { objective: maxObj, colValue: maxCol, rowDual: maxDual, colDual: maxRedc },
  solveMs: { highsJs: Math.round(tJs), highspy: Math.round(tPy) }, wallMs: Math.round(performance.now() - t0), examples: examples.slice(0, 5) };
console.log(JSON.stringify(out));
