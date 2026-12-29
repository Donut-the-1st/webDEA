/**
 * Large runs in the page, for measuring rather than for every test run: it
 * runs only when E2E_LARGE_DIR names a folder holding parameters files
 * (`<case>.txt`) with their data files, such as those made with
 * scripts/make_large_data.ts. If the folder also holds pyDEA's files for a
 * case (`pydea/<case>/result.xlsx` and `pydea/<case>/result/*.csv`, from
 * scripts/make_reference.py), the page's files are compared with them as in
 * pydea-parity.spec.ts.
 *
 * For each case it records how long loading, the run and saving take, how
 * late the page answers while the worker solves and while it saves (the
 * worst delay of a timer on the page's main thread), the sizes of the files, and the
 * differences from pyDEA, in `<folder>/browser-<browser>.json`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Download, Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import readXlsxFile from 'read-excel-file/universal-single-thread';
import { readDataFile, readParametersFile, tableToData } from '../src/io/index.ts';
import type { XlsxCell } from '../tests/io-reference.ts';
import { compareCsv, compareXlsx, decodeCsv } from './compare-output.ts';
import type { Sheet } from './compare-output.ts';

const folder = process.env.E2E_LARGE_DIR;
const cases = folder ? fs.readdirSync(folder).filter((f) => f.endsWith('.txt')).map((f) => f.slice(0, -4)).sort() : [];
test.skip(!folder, 'set E2E_LARGE_DIR to run the large cases');
test.describe.configure({ mode: 'serial' });

async function bytesOf(download: Download): Promise<Uint8Array> {
  return new Uint8Array(fs.readFileSync((await download.path())!));
}

async function save(page: Page, format: 'xlsx' | 'csv'): Promise<{ bytes: Uint8Array; ms: number }> {
  await page.locator(`input[name="solution-format"][value="${format}"]`).check();
  if (format === 'csv') await page.locator('#csv-style').selectOption('pydea');
  const start = Date.now();
  const downloading = page.waitForEvent('download', { timeout: 600_000 });
  await page.getByRole('button', { name: 'Save solution' }).click();
  const bytes = await bytesOf(await downloading);
  return { bytes, ms: Date.now() - start };
}

const results: Record<string, unknown>[] = [];

for (const name of cases) {
  test(name, async ({ page }, info) => {
    test.setTimeout(3 * 3600_000);
    const params = readParametersFile(`${name}.txt`, fs.readFileSync(path.join(folder!, `${name}.txt`)));
    const dataPath = path.join(folder!, path.basename(params.DATA_FILE.trim()));
    await page.goto('./');
    await expect(page.locator('#status')).toHaveText('Ready.', { timeout: 60_000 });

    let start = Date.now();
    await page.locator('#params-file').setInputFiles([path.join(folder!, `${name}.txt`), dataPath]);
    await expect(page.locator('#status')).toHaveText(`Loaded parameters from ${name}.txt.`, { timeout: 600_000 });
    const loadMs = Date.now() - start;

    // the worst delay of a 50 ms timer on the main thread while the worker solves
    await page.evaluate(() => {
      const w = window as unknown as { worstDelay: number; probe: number };
      w.worstDelay = 0;
      let last = performance.now();
      w.probe = window.setInterval(() => {
        const now = performance.now();
        w.worstDelay = Math.max(w.worstDelay, now - last - 50);
        last = now;
      }, 50);
    });
    start = Date.now();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.locator('#status')).toHaveText(/^Solving: \d+ of \d+ LPs$/, { timeout: 60_000 });
    await expect(page.locator('#status')).toHaveText(/^Solved \d+ models? in/, { timeout: 3 * 3600_000 - 60_000 });
    const runMs = Date.now() - start;
    const status = await page.locator('#status').textContent();
    const worstDelayMs = await page.evaluate(() => {
      const w = window as unknown as { worstDelay: number; probe: number };
      clearInterval(w.probe);
      return Math.round(w.worstDelay);
    });

    // the same probe while the two files are saved
    await page.evaluate(() => {
      const w = window as unknown as { worstDelay: number; probe: number };
      w.worstDelay = 0;
      let last = performance.now();
      w.probe = window.setInterval(() => {
        const now = performance.now();
        w.worstDelay = Math.max(w.worstDelay, now - last - 50);
        last = now;
      }, 50);
    });
    const xlsx = await save(page, 'xlsx');
    const csv = await save(page, 'csv');
    const worstSaveDelayMs = await page.evaluate(() => {
      const w = window as unknown as { worstDelay: number; probe: number };
      clearInterval(w.probe);
      return Math.round(w.worstDelay);
    });
    const result: Record<string, unknown> = {
      case: name,
      browser: info.project.name,
      loadMs,
      runMs,
      status,
      worstMainThreadDelayMs: worstDelayMs,
      worstMainThreadDelayWhileSavingMs: worstSaveDelayMs,
      xlsx: { bytes: xlsx.bytes.length, saveMs: xlsx.ms },
      csvZip: { bytes: csv.bytes.length, saveMs: csv.ms },
    };

    const pydea = path.join(folder!, 'pydea', name);
    if (fs.existsSync(path.join(pydea, 'result.xlsx'))) {
      // read-excel-file reads a sheet's XML as one string, which Node limits
      // to 512 MiB: larger files are compared by their csv files only
      let got: Sheet[] | undefined;
      let want: Sheet[] | undefined;
      try {
        got = (await readXlsxFile(xlsx.bytes, { trim: false })) as Sheet[];
        want = (await readXlsxFile(new Uint8Array(fs.readFileSync(path.join(pydea, 'result.xlsx'))), { trim: false })) as { sheet: string; data: XlsxCell[][] }[];
      } catch (e) {
        if (!(e instanceof Error && /string longer than/.test(e.message))) throw e;
        result.xlsxCompared = 'no: too large to read in Node; csv files compared';
        got = want = undefined;
      }
      const gotCsv = new Map(Object.entries(unzipSync(csv.bytes)).map(([f, b]) => [path.basename(f, '.csv'), decodeCsv(b)]));
      const wantCsv = new Map(fs.readdirSync(path.join(pydea, 'result')).map((f) => [f.slice(0, -4), fs.readFileSync(path.join(pydea, 'result', f), 'utf8')]));
      // with the categories in another order than pyDEA's, degenerate LPs can
      // have other optimal weights and lambdas (tests/large.test.ts checks them)
      const reference = JSON.parse(fs.readFileSync(path.join(pydea, 'reference.json'), 'utf8')) as { pyDEACategoryOrder: { inputs: string[]; outputs: string[] } };
      const list = (v: string) => v.split(';').map((c) => c.trim()).filter(Boolean);
      const sameOrder =
        JSON.stringify(reference.pyDEACategoryOrder) === JSON.stringify({ inputs: list(params.INPUT_CATEGORIES), outputs: list(params.OUTPUT_CATEGORIES) });
      result.categoryOrderAsPyDEA = sameOrder;
      const options = {
        otherSolution: (params.DEA_FORM.trim() === 'multi' && params.MODEL_TYPE.trim() !== 'SBM') || !sameOrder,
        outputFile: params.OUTPUT_FILE,
        dmus: tableToData(await readDataFile(path.basename(dataPath), fs.readFileSync(dataPath))).data.dmus.length,
      };
      const differences = [...(got && want ? compareXlsx(got, want, options) : []), ...compareCsv(gotCsv, wantCsv, options)];
      result.differencesFromPyDEA = differences.length;
      result.firstDifferences = differences.slice(0, 20);
      fs.writeFileSync(path.join(folder!, `differences-${name}-${info.project.name}.log`), differences.join("\n"));
      const bySheet: Record<string, number> = {};
      for (const d of differences) {
        const sheet = d.split(/[ :]/)[0]!;
        bySheet[sheet] = (bySheet[sheet] ?? 0) + 1;
      }
      result.differencesBySheet = bySheet;
    }
    results.push(result);
    fs.writeFileSync(path.join(folder!, `browser-${info.project.name}.json`), JSON.stringify(results, null, 2));
    expect(result.firstDifferences ?? [], 'differences from pyDEA').toEqual([]);
  });
}
