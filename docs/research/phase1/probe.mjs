import loadHighs from 'highs';
const highs = await loadHighs();
const C = highs.constants;
const out = {};
const statusName = Object.fromEntries(Object.entries(C.modelStatus).map(([k, v]) => [v, k]));

// 1. options pyDEA sets
const opts = { solver: 'simplex', random_seed: 0, simplex_strategy: 1, primal_feasibility_tolerance: 1e-10,
  dual_feasibility_tolerance: 1e-10, presolve: 'off', simplex_scale_strategy: 0, output_flag: false, log_to_console: false };
out.options = {};
highs.withModel(undefined, (m) => {
  for (const [k, v] of Object.entries(opts)) {
    try { m.options.set(k, v); out.options[k] = 'ok: ' + JSON.stringify(m.options.get(k)); } catch (e) { out.options[k] = 'ERR ' + e.message; }
  }
  for (const k of ['simplex_strategy']) { m.options.set(k, 4); out.options[k + '=4 (primal)'] = m.options.get(k); }
  for (const k of ['threads', 'parallel']) { try { m.options.set(k, k === 'threads' ? 1 : 'off'); out.options[k] = 'ok'; } catch (e) { out.options[k] = 'ERR ' + e.message; } }
});

// helper: build and solve a small LP from LP text
function solveText(text, extra = {}) {
  return highs.withModel({ format: 'lp', data: text }, (m) => {
    m.options.set({ output_flag: false, solver: 'simplex', ...extra });
    m.run();
    const st = m.getModelStatus();
    const r = { status: statusName[st] };
    if (st === C.modelStatus.optimal) { const s = m.getSolution(); r.obj = m.getObjectiveValue(); r.col = [...s.colValue]; r.rowDual = [...s.rowDual]; r.colDual = [...s.colDual]; }
    return r;
  });
}
// 2. statuses
out.status = {
  optimal: solveText('Minimize\n obj: x + y\nSubject To\n c1: x + y >= 1\nEnd').status,
  infeasible: solveText('Minimize\n obj: x\nSubject To\n c1: x >= 2\n c2: x <= 1\nEnd').status,
  unbounded: solveText('Maximize\n obj: x\nSubject To\n c1: x - y <= 1\nEnd').status,
  // primal and dual infeasible: presolve reports infeasible-or-unbounded
  unboundedOrInfeasible_presolveOn: solveText('Minimize\n obj: - x - y\nSubject To\n c1: x - y >= 1\n c2: - x + y >= 1\nBounds\n x free\n y free\nEnd').status,
  unboundedOrInfeasible_presolveOff: solveText('Minimize\n obj: - x - y\nSubject To\n c1: x - y >= 1\n c2: - x + y >= 1\nBounds\n x free\n y free\nEnd', { presolve: 'off' }).status,
};

// 3. dual signs for max vs equivalent min
const maxLp = 'Maximize\n obj: 3 x + 2 y\nSubject To\n c1: x + y <= 4\n c2: x + 3 y <= 6\n c3: x >= 1\nEnd';
const minLp = 'Minimize\n obj: - 3 x - 2 y\nSubject To\n c1: x + y <= 4\n c2: x + 3 y <= 6\n c3: x >= 1\nEnd';
out.dualSigns = { max: solveText(maxLp), minOfNegated: solveText(minLp) };

// 4. precision through LP text vs typed arrays
const vals = [0.1 + 0.2, 1 / 3, 8724710.964911133, 156.6423535874508, 1e-7 / 3, 123456789.12345679];
const lpText = 'Minimize\n obj: ' + vals.map((v, i) => `${i ? '+ ' : ''}${v} x${i}`).join(' ') + '\nSubject To\n' +
  vals.map((v, i) => ` r${i}: ${v} x${i} >= ${v}`).join('\n') + '\nEnd';
highs.withModel({ format: 'lp', data: lpText }, (m) => {
  const lp = m.getLp('csc');
  out.lpTextPrecision = { costExact: vals.every((v, i) => lp.colCost[i] === v), matrixExact: vals.every((v, i) => lp.matrix.values[i] === v),
    rhsExact: vals.every((v, i) => lp.rowLower[i] === v), cost: [...lp.colCost] };
  const exported = m.exportModel('lp');
  const back = highs.withModel({ format: 'lp', data: exported }, (m2) => [...m2.getLp("csc").colCost]);
  out.lpExportRoundTrip = { exact: vals.every((v, i) => back[i] === v), sample: exported.split('\n').slice(0, 3).join(' | ') };
});
out.lpTextNumberFormats = {};
for (const s of ['1e-7', '1E+05', '.5', '5.', '-0', '1.7976931348623157e308', '4.9e-324']) {
  try { const r = highs.withModel({ format: 'lp', data: `Minimize\n obj: ${s} x\nSubject To\n c: x >= 1\nEnd` }, (m) => m.getLp("csc").colCost[0]); out.lpTextNumberFormats[s] = r; }
  catch (e) { out.lpTextNumberFormats[s] = 'ERR ' + e.message.slice(0, 80); }
}

// 5. names
out.names = {};
const tryName = (n) => {
  try {
    return highs.withModel({ format: 'lp', data: `Minimize\n obj: ${n}\nSubject To\n c1: ${n} >= 1\nEnd` }, (m) => {
      m.options.set('output_flag', false); m.run();
      const nm = m.getColName(0);
      return nm === n ? 'ok' : `parsed as "${nm}" (${m.getDimensions().numCols} cols)`;
    });
  } catch (e) { return 'ERR ' + e.message.slice(0, 60); }
};
for (const n of ['x_1', 'dmu 1', '1x', 'e1', 'E2', 'x[1]', 'x.1', 'x-1', 'x:1', 'ÅÄÖ', 'x' + 'a'.repeat(300), 'inf', 'free', 'st']) out.names[n] = tryName(n);
out.persistentNames = {};
highs.withModel(undefined, (m) => {
  m.addVars([0, 0], [Infinity, Infinity]);
  for (const n of ['dmu 1', 'Doctors (FTE)', 'ÅÄÖ', '']) {
    try { m.passColName(0, n); out.persistentNames[JSON.stringify(n)] = m.getColName(0) === n ? 'ok' : 'changed'; } catch (e) { out.persistentNames[JSON.stringify(n)] = 'ERR ' + e.message.slice(0, 60); }
  }
  try { m.passColName(0, 'same'); m.passColName(1, 'same'); out.persistentNames.duplicate = 'accepted'; } catch (e) { out.persistentNames.duplicate = 'ERR ' + e.message.slice(0, 60); }
});

// 6. module creation cost
let t = performance.now();
for (let i = 0; i < 5; i++) await loadHighs();
out.loadHighsMs = (performance.now() - t) / 5;
console.log(JSON.stringify(out, null, 1));
