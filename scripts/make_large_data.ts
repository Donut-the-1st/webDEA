/**
 * Writes the synthetic data set of tests/large-data.ts as a csv or xlsx
 * file, for measuring large runs in the page and in pyDEA
 * (e2e/large.spec.ts, docs/research/phase6/).
 *
 * usage: node scripts/make_large_data.ts <DMUs> <out.csv|out.xlsx>
 */
import fs from 'node:fs';
import { sheetsToXlsx } from '../src/io/index.ts';
import type { OutputSheet } from '../src/io/index.ts';
import { LARGE_HEADER, largeData } from '../tests/large-data.ts';

const [countText, out] = process.argv.slice(2);
const count = Number(countText);
if (!Number.isInteger(count) || count < 2 || !out || !/\.(csv|xlsx)$/.test(out)) {
  console.error('usage: node scripts/make_large_data.ts <DMUs> <out.csv|out.xlsx>');
  process.exit(1);
}
const rows: (string | number)[][] = [LARGE_HEADER, ...largeData(count)];
if (out.endsWith('.csv')) {
  fs.writeFileSync(out, rows.map((r) => r.join(',')).join('\n') + '\n');
} else {
  // one sheet named Data, written as webDEA writes its xlsx files
  const sheet: OutputSheet = { name: 'Data', writes: rows.flatMap((r, i) => r.map((value, c) => [i, c, value] as [number, number, string | number])) };
  fs.writeFileSync(out, await sheetsToXlsx([sheet]));
}
console.log(`${out}: ${count} DMUs`);
