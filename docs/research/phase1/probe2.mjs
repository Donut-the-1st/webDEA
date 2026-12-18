import loadHighs from 'highs';
const highs = await loadHighs();
const C = highs.constants;
const statusName = Object.fromEntries(Object.entries(C.modelStatus).map(([k, v]) => [v, k]));
const out = {};
// after an abort, is the module still usable?
try { highs.withModel({ format: 'lp', data: 'Minimize\n obj: x[1]\nSubject To\n c1: x[1] >= 1\nEnd' }, (m) => m.run()); } catch (e) { out.abort = e.constructor.name + ': ' + e.message.slice(0, 50); }
try { out.afterAbort = highs.withModel({ format: 'lp', data: 'Minimize\n obj: x\nSubject To\n c1: x >= 1\nEnd' }, (m) => { m.options.set('output_flag', false); m.run(); return statusName[m.getModelStatus()]; }); } catch (e) { out.afterAbort = 'ERR ' + e.message.slice(0, 80); }
try { out.afterAbortOneShot = highs.solve('Minimize\n obj: x\nSubject To\n c1: x >= 1\nEnd', { output_flag: false }).Status; } catch (e) { out.afterAbortOneShot = 'ERR ' + e.message.slice(0, 80); }
// infeasible-or-unbounded candidates
const cands = {
  freeColNegCostPlusInfeasibleRows: 'Minimize\n obj: - z\nSubject To\n c1: x - y >= 1\n c2: - x + y >= 1\nBounds\n z free\nEnd',
  unboundedRayAndInfeasible: 'Minimize\n obj: - x - y\nSubject To\n c1: x - y >= 1\n c2: - x + y >= 1\nBounds\n x free\n y free\nEnd',
  emptyColNegCost: 'Minimize\n obj: - z + x\nSubject To\n c1: x >= 1\n c2: x <= 0\nBounds\n z >= 0\nEnd',
};
out.ioru = {};
const h2 = await loadHighs();
for (const [k, t] of Object.entries(cands)) for (const p of ['on', 'off']) {
  out.ioru[k + '/presolve ' + p] = h2.withModel({ format: 'lp', data: t }, (m) => { m.options.set({ output_flag: false, solver: 'simplex', presolve: p }); m.run(); return statusName[m.getModelStatus()]; });
}
console.log(JSON.stringify(out, null, 1));
