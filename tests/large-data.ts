/**
 * A synthetic DEA data set of a given size, for testing large runs. The same
 * size always gives the same data.
 *
 * Each DMU has three inputs and two outputs. Outputs follow a Cobb-Douglas
 * frontier of the inputs, shrunk by a random inefficiency, so scores spread
 * between about 0.3 and 1, and a few DMUs are on the frontier. Values have
 * six significant digits and differ in size (tens to millions), as real
 * data does.
 */
export const LARGE_HEADER = ['DMU', 'Labour', 'Capital', 'Energy', 'Output', 'Quality'];

/** mulberry32: a small seeded generator, so a size always gives the same data. */
function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The rows of the data set (without the header): a DMU name, then the five values. */
export function largeData(count: number): [string, number, number, number, number, number][] {
  const random = generator(count);
  const between = (low: number, high: number) => low * Math.exp(random() * Math.log(high / low));
  const sixDigits = (x: number) => Number(x.toPrecision(6));
  const width = String(count).length;
  const rows: [string, number, number, number, number, number][] = [];
  for (let d = 0; d < count; d++) {
    const labour = between(10, 5000);
    const capital = between(1e3, 5e6);
    const energy = between(100, 2e5);
    const frontier = 3 * labour ** 0.4 * capital ** 0.3 * energy ** 0.2;
    // about one DMU in fifty is efficient
    const inefficiency = random() < 0.02 ? 1 : 0.3 + 0.7 * random() ** 0.5;
    const output = frontier * inefficiency;
    const quality = between(0.5, 1.5) * output ** 0.5 * inefficiency;
    const values = [labour, capital, energy, output, quality].map(sixDigits) as [number, number, number, number, number];
    rows.push([`D${String(d + 1).padStart(width, '0')}`, ...values]);
  }
  return rows;
}
