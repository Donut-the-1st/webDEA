import loadHighs from 'highs';
const highs = await loadHighs();
const lp = 'Minimize\n obj: theta\nSubject To\n' + Array.from({ length: 20 }, (_, i) => ` r${i}: ${i + 1} l${i} + ${(i * 7) % 11 + 1} l${(i + 1) % 20} - ${i + 3} theta <= 0`).join('\n') + '\n s: ' + Array.from({ length: 20 }, (_, i) => `l${i}`).join(' + ') + ' >= 1\nBounds\n theta free\nEnd';
const res = {};
const mem = () => ({ wasmMB: +(highs.memoryBytes / 2 ** 20).toFixed(1), rssMB: +(process.memoryUsage().rss / 2 ** 20).toFixed(1) });
res.start = mem();
let t = performance.now();
for (let i = 0; i < 20000; i++) highs.solve(lp, { output_flag: false });
res.oneShot20k = { ...mem(), msPerSolve: +((performance.now() - t) / 20000).toFixed(3) };
t = performance.now();
for (let i = 0; i < 20000; i++) { const m = highs.createModel({ format: 'lp', data: lp }); m.options.set('output_flag', false); m.run(); m.getSolution(); m.dispose(); }
res.persistentCreateDispose20k = { ...mem(), msPerSolve: +((performance.now() - t) / 20000).toFixed(3) };
const m = highs.createModel({ format: 'lp', data: lp }); m.options.set('output_flag', false);
t = performance.now();
for (let i = 0; i < 50000; i++) { m.changeColCost(1 + (i % 20), (i % 3) * 1e-3); m.run(); m.getSolution(); }
res.oneModelHot50k = { ...mem(), msPerSolve: +((performance.now() - t) / 50000).toFixed(3) };
m.dispose();
// leak check: create without dispose
for (let i = 0; i < 2000; i++) { const x = highs.createModel({ format: 'lp', data: lp }); x.run(); }
res.leaked2kModels = mem();
console.log(JSON.stringify(res));
