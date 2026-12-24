/**
 * End to end against pyDEA: every solved case of the reference set
 * (tests/reference, pyDEA b3d7870) is loaded in the page from its parameters
 * file and data file, run in the worker, and saved as xlsx and as csv
 * (pyDEA format). The downloaded files are compared with the files pyDEA's
 * CLI wrote for the case (rules in compare-output.ts), and with the files
 * webDEA's core writes in Node for the same run, which must be identical:
 * the page adds nothing to the numbers and HiGHS in the browser's
 * WebAssembly gives the same results as in Node.
 *
 * E2E_BASE_URL runs it against another copy of the site, such as the
 * deployed one (see playwright.config.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Download, Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import readXlsxFile from 'read-excel-file/universal-single-thread';
import { runDea } from '../src/core/index.ts';
import { createHighs } from '../src/solver/index.ts';
import type { Highs } from '../src/solver/index.ts';
import { baseName, readDataFile, readParametersFile, sheetsToXlsx, sheetToCsv, solutionSheets, tableToData } from '../src/io/index.ts';
import { caseDataPath, pydeaCsvFiles, pydeaXlsx } from '../tests/io-reference.ts';
import { loadReference, REFERENCE_ROOT, referenceCases, referenceData } from '../tests/reference.ts';
import { compareCsv, compareXlsx, decodeCsv, trimRows } from './compare-output.ts';
import type { Sheet } from './compare-output.ts';

/**
 * Cases with a category named by a number (7), which pyDEA's CLI accepts and
 * its GUI, like the page, does not (dea_utils.py: validate_category_name).
 * Their files are compared in Node only (tests/io-output.test.ts).
 */
const CLI_ONLY = ['env_missing_dummy_numeric', 'env_missing_leave_out_numeric'];
const solvedCases = referenceCases().filter((c) => !c.startsWith('error_') && !CLI_ONLY.includes(c));
const caseFile = (name: string) => path.join(REFERENCE_ROOT, 'cases', `${name}.txt`);

let highs: Highs | undefined;
const nodeHighs = async () => (highs ??= await createHighs());

async function bytesOf(download: Download): Promise<Uint8Array> {
  return new Uint8Array(fs.readFileSync((await download.path())!));
}

async function save(page: Page, format: 'xlsx' | 'csv'): Promise<{ name: string; bytes: Uint8Array }> {
  await page.locator(`input[name="solution-format"][value="${format}"]`).check();
  if (format === 'csv') await page.locator('#csv-style').selectOption('pydea');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save solution' }).click();
  const download = await downloading;
  return { name: download.suggestedFilename(), bytes: await bytesOf(download) };
}

/** The csv files of a downloaded zip, by sheet name (the zip holds one folder). */
function csvFiles(zip: Uint8Array): Map<string, string> {
  const files = unzipSync(zip);
  return new Map(Object.entries(files).map(([file, bytes]) => [path.basename(file, '.csv'), decodeCsv(bytes)]));
}

for (const name of CLI_ONLY) {
  test(`${name}: the page leaves out the category named 7, as pyDEA's GUI does`, async ({ page }) => {
    await page.goto('./');
    await expect(page.locator('#status')).toHaveText('Ready.', { timeout: 60_000 });
    await page.locator('#params-file').setInputFiles([caseFile(name), caseDataPath(name)]);
    await expect(page.locator('#status')).toHaveText(`Loaded parameters from ${name}.txt.`, { timeout: 60_000 });
    await expect(page.locator('input[data-kind="header"][data-column="1"]')).toHaveValue('7');
    await expect(page.locator('input[data-kind="header"][data-column="1"]')).toHaveAttribute('title', 'A category name cannot be a number');
    await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['Staff']);
  });
}

for (const name of solvedCases) {
  test(`${name}: the page's files match pyDEA's`, async ({ page }) => {
    // Book1 has 1,000 DMUs
    test.setTimeout(name.includes('book1') ? 600_000 : 120_000);
    const reference = loadReference(name);
    const dataPath = caseDataPath(name);
    const multiplier = reference.parameters.DEA_FORM === 'multi' && reference.parameters.MODEL_TYPE.trim() !== 'SBM';

    await page.goto('./');
    await expect(page.locator('#status')).toHaveText('Ready.', { timeout: 60_000 });
    await page.locator('#params-file').setInputFiles([caseFile(name), dataPath]);
    // a workbook with several sheets: pyDEA's CLI reads the first one, the GUI and the page ask
    const loaded = page.locator('#status').filter({ hasText: `Loaded parameters from ${name}.txt.` });
    const dialog = page.getByRole('dialog', { name: 'Choose a sheet' });
    await expect(loaded.or(dialog)).toBeVisible({ timeout: 60_000 });
    if (await dialog.isVisible()) {
      const select = dialog.getByLabel('Choose sheet name where data is stored:');
      await select.selectOption({ index: 0 });
      await dialog.getByRole('button', { name: 'OK' }).click();
    }
    await expect(page.locator('#status')).toHaveText(`Loaded parameters from ${name}.txt.`, { timeout: 60_000 });
    await expect(page.locator('#data-file-name')).toHaveText(`File: ${path.basename(dataPath)}`);
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.locator('#status')).toHaveText(/^Solved \d+ models? in/, { timeout: name.includes('book1') ? 540_000 : 90_000 });

    const xlsx = await save(page, 'xlsx');
    const csv = await save(page, 'csv');
    const stem = path.basename(dataPath).replace(/\.[^.]*$/, '');
    expect(xlsx.name).toBe(`${stem}_result.xlsx`);
    expect(csv.name).toBe(`${stem}_result.zip`);
    const gotXlsx = (await readXlsxFile(xlsx.bytes, { trim: false })) as Sheet[];
    const gotCsv = csvFiles(csv.bytes);

    // against pyDEA's files
    const options = { otherSolution: multiplier, outputFile: reference.parameters.OUTPUT_FILE, dmus: referenceData(reference).dmus.length };
    const differences = [
      ...compareXlsx(gotXlsx, (await pydeaXlsx(name)) as Sheet[], options),
      ...compareCsv(gotCsv, pydeaCsvFiles(name), options),
    ];
    expect(differences, 'differences from pyDEA').toEqual([]);

    // against webDEA's core in Node, run with the parameters the page loaded
    const params = { ...readParametersFile(`${name}.txt`, fs.readFileSync(caseFile(name))), DATA_FILE: baseName(dataPath) };
    const input = tableToData(await readDataFile(baseName(dataPath), fs.readFileSync(dataPath)));
    const outcome = runDea(await nodeHighs(), input.data, params);
    const sheets = solutionSheets({ outcome, input, params, runDate: new Date(), seconds: 0 });
    const nodeXlsx = (await readXlsxFile(await sheetsToXlsx(sheets), { trim: false })) as Sheet[];
    expect(gotXlsx.map((s) => s.sheet)).toEqual(nodeXlsx.map((s) => s.sheet));
    // the Parameters sheet holds the run date and time, and the parameters
    // as the page's controls set them (compared with pyDEA's above)
    gotXlsx.forEach((sheet, s) => {
      if (sheet.sheet !== 'Parameters') expect(trimRows(sheet.data), `${sheet.sheet} as webDEA's core writes it`).toEqual(trimRows(nodeXlsx[s]!.data));
    });
    for (const sheet of sheets) {
      if (sheet.name === 'Parameters') continue;
      expect(gotCsv.get(sheet.name), `${sheet.name}.csv as webDEA's core writes it`).toBe(`\uFEFF${sheetToCsv(sheet)}`);
    }
  });
}
