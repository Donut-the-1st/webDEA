/**
 * Times webDEA's radial models on a fixture's data (default: Book1, 1000 DMUs).
 * usage: node scripts/bench.ts [fixture] [repeats]
 */
import { solveEnvelopment, solveMultiplier } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import { loadFixture, specOf } from '../tests/fixtures.ts';

const [name = 'env_book1', repeats = '3'] = process.argv.slice(2);
const fixture = loadFixture(name);
let t = performance.now();
const highs = await createHighs();
console.log(`load HiGHS: ${(performance.now() - t).toFixed(0)} ms`);
for (const form of ['envelopment', 'multiplier'] as const) {
  const times: number[] = [];
  for (let k = 0; k < Number(repeats); k++) {
    t = performance.now();
    for (const model of fixture.models) {
      const spec = specOf(fixture, model);
      (form === 'envelopment' ? solveEnvelopment : solveMultiplier)(highs, fixture.data, spec);
    }
    times.push(performance.now() - t);
  }
  console.log(`${form}: ${fixture.models.length} models x ${fixture.data.dmus.length} DMUs: ` +
    `${times.map((x) => x.toFixed(0)).join(', ')} ms; Wasm memory ${(highs.memoryBytes / 2 ** 20).toFixed(0)} MiB`);
}
