/**
 * The page in real browsers (Chromium, Firefox, WebKit), on the production
 * build under the GitHub Pages base path: loading files, editing the table,
 * the options' rules, the weights editor, runs with progress and cancel, and
 * the downloaded files. A reference case from pyDEA checks that the scores
 * in the downloaded xlsx file match pyDEA's.
 */
import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import type { Download, Locator, Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import readXlsxFile from 'read-excel-file/universal-single-thread';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import { PYDEA_COMMIT } from '../src/version.ts';
import { chooseExample, csvFile, open, openAdvanced, paste, runAndWait } from './page.ts';

const root = path.resolve(import.meta.dirname, '..');
const pydeaData = (name: string) => path.join(root, 'tests/reference/data/pydea-tests', name);
const caseFile = (name: string) => path.join(root, 'tests/reference/cases', `${name}.txt`);

async function bytesOf(download: Download): Promise<Uint8Array> {
  return new Uint8Array(fs.readFileSync((await download.path())!));
}

/** The notice beside Run when the weights editor has lines that can't be used. */
const NOTICE = "Some of the weight restrictions can't be used. Run stops until they are corrected or deleted. For details, see the Weights editor tab.";

test('HiGHS loads in the worker under the Pages base path', async ({ page }) => {
  await open(page);
  await expect(page.locator('#highs-version')).toHaveText(/^HiGHS 1\.\d+\.\d+ \(ae2dc9e/);
});

test('the foot of the page shows which versions of webDEA and pyDEA are used', async ({ page }) => {
  await open(page);
  const footer = page.locator('footer');
  const pydea = PYDEA_COMMIT.slice(0, 7);
  await expect(footer).toContainText(new RegExp(`webDEA \\d{4}-\\d\\d-\\d\\d \\([0-9a-f]{7}\\),\\s+matching pyDEA ${pydea}\\.\\s+Solver: HiGHS 1\\.\\d+\\.\\d+ \\(ae2dc9e`));
  await expect(footer.getByRole('link', { name: pydea, exact: true })).toHaveAttribute('href', `https://github.com/Donut-the-1st/pyDEA/commit/${PYDEA_COMMIT}`);
  await expect(footer.getByRole('link', { name: 'pyDEA', exact: true })).toHaveAttribute('href', 'https://github.com/Donut-the-1st/pyDEA');
  await expect(footer.getByRole('link', { name: 'webDEA', exact: true })).toHaveAttribute('href', 'https://github.com/Donut-the-1st/webDEA');
});

const PRIVACY =
  "Your data stays on your computer. webDEA reads, solves and saves your files in your browser and doesn't send them anywhere. It stores nothing between visits, and uses no cookies and no tracking. The site is hosted by GitHub, which logs visitors' IP addresses.";

/** The first line of the project's licence and of every file in licenses/. */
const licenceLines = (): string[] =>
  ['LICENSE', ...fs.readdirSync(path.join(root, 'licenses')).map((name) => `licenses/${name}`)].map(
    (file) => fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/).find((line) => line.trim())!,
  );

test('the links at the foot of the page open the licences and the privacy text in a new tab', async ({ page, context }) => {
  const requests: string[] = [];
  context.on('request', (request) => requests.push(request.url()));
  await open(page);
  await chooseExample(page, 'page181');
  await expect(page.locator('#data-file-name')).toHaveText('File: page181.csv');
  const footer = page.locator('footer');
  await expect(footer.getByRole('link', { name: 'Report a problem on GitHub', exact: true })).toHaveAttribute('href', 'https://github.com/Donut-the-1st/webDEA/issues');

  const follow = async (name: string): Promise<Page> => {
    const opening = context.waitForEvent('page');
    await footer.getByRole('link', { name, exact: true }).click();
    const legal = await opening;
    await legal.waitForLoadState();
    return legal;
  };

  const licences = await follow('Copyright and licences (new tab)');
  expect(new URL(licences.url()).pathname).toBe(new URL('legal.html', page.url()).pathname);
  expect(new URL(licences.url()).hash).toBe('#licences');
  await expect(licences.getByRole('heading', { name: 'Copyright and licences', exact: true })).toBeInViewport();
  await expect(licences.getByRole('heading', { level: 3 })).toHaveText([
    'webDEA', 'pyDEA', 'fflate', 'HiGHS', 'highs-js', 'read-excel-file', 'saxen', 'write-excel-file',
  ]);
  for (const line of licenceLines()) await expect(licences.locator('main')).toContainText(line);

  const privacy = await follow('Privacy (new tab)');
  expect(new URL(privacy.url()).hash).toBe('#privacy');
  await expect(privacy.getByRole('heading', { name: 'Privacy', exact: true })).toBeInViewport();
  await expect(privacy.locator('#privacy-text')).toHaveText(PRIVACY);
  await expect(privacy.getByRole('link', { name: "GitHub's privacy statement" })).toHaveAttribute(
    'href',
    'https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement',
  );
  await expect(privacy.locator('body > p').first()).toHaveText('Open webDEA. If you came here from webDEA, your work is still open in its own tab.');
  await privacy.getByRole('link', { name: 'Open webDEA', exact: true }).click();
  await expect(privacy.locator('#data-file-name')).toBeVisible();

  // the work in the first tab is as it was, and nothing was asked of another site
  await expect(page.locator('#data-file-name')).toHaveText('File: page181.csv');
  const elsewhere = requests.filter((url) => !/^(data|blob):/.test(url) && new URL(url).origin !== new URL(page.url()).origin);
  expect(elsewhere).toEqual([]);
});

test('the licences and the privacy text are there without JavaScript, and can be printed', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
  const page = await context.newPage();
  await page.goto('./legal.html');
  await expect(page.locator('#privacy-text')).toHaveText(PRIVACY);
  for (const line of licenceLines()) await expect(page.locator('main')).toContainText(line);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#privacy-text')).toBeVisible();
  await context.close();
});

test('a reference case loaded with its data matches pyDEA', async ({ page }) => {
  const name = 'env_abs_example2';
  const reference = JSON.parse(fs.readFileSync(path.join(root, 'tests/reference/pydea', name, 'reference.json'), 'utf8')) as {
    models: { model: string; dmus: { name: string; efficiency?: number }[] }[];
  };
  await open(page);
  await page.locator('#params-file').setInputFiles([caseFile(name), pydeaData('DEA_example2_data.csv')]);
  await expect(page.locator('#status')).toHaveText(`Loaded parameters from ${name}.txt.`);
  await expect(page.locator('#data-file-name')).toHaveText('File: DEA_example2_data.csv');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['I1', 'I2', 'I3']);
  await expect(page.locator('#output-categories th[scope="row"]')).toHaveText(['O1', 'O2']);
  await expect(page.locator('input[name="rts"][value="CRS"]')).toBeChecked();
  await expect(page.locator('input[name="orientation"][value="both"]')).toBeChecked();
  await expect(page.getByRole('tab', { name: 'Weights editor*' })).toBeVisible();

  await runAndWait(page);
  await expect(page.getByRole('tab', { name: 'Solution*' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Efficiency', exact: true })).toBeVisible();
  await expect(page.locator('#solution-data-file')).toHaveText('Data from file: DEA_example2_data.csv');

  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save solution' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('DEA_example2_data_result.xlsx');
  await expect(page.getByRole('tab', { name: 'Solution', exact: true })).toBeVisible();
  const sheets = await readXlsxFile(await bytesOf(download));
  expect(sheets.map((s) => s.sheet)).toContain('EfficiencyScores');
  // EfficiencyScores: each model's block starts with its label
  const scores = new Map<string, Map<string, number>>();
  let model: Map<string, number> | undefined;
  for (const row of sheets.find((s) => s.sheet === 'EfficiencyScores')!.data) {
    const [first, second] = row;
    if (typeof first === 'string' && reference.models.some((m) => m.model === first)) scores.set(first, (model = new Map()));
    else if (model && typeof first === 'string' && typeof second === 'number') model.set(first, second);
  }
  expect([...scores.keys()]).toEqual(reference.models.map((m) => m.model));
  for (const m of reference.models) {
    for (const dmu of m.dmus) expect(Math.abs(scores.get(m.model)!.get(dmu.name)! - dmu.efficiency!)).toBeLessThanOrEqual(1e-9);
  }
});

test('editing the table: names, highlighting and usable columns', async ({ page }) => {
  await open(page);
  const cellInput = (r: number, c: number) => page.locator(`input[data-kind="cell"][data-row="${r}"][data-column="${c}"]`);
  await cellInput(0, 0).fill('3');
  // pyDEA names an unnamed row and column
  await expect(page.locator('input[data-kind="name"][data-row="0"]')).toHaveValue('DMU1');
  await expect(page.locator('input[data-kind="header"][data-column="0"]')).toHaveValue('Category1');
  await cellInput(1, 0).fill('0');
  await expect(cellInput(1, 0).locator('..')).toHaveClass('zero');
  const useAs = page.getByRole('combobox', { name: 'Use Category1 as' });
  await expect(useAs).toBeEnabled();
  await useAs.selectOption('Input');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['Category1']);
  // a negative value leaves the column chosen, and stops the run
  await cellInput(1, 0).fill('-1');
  await expect(cellInput(1, 0)).toHaveAttribute('aria-invalid', 'true');
  await expect(useAs).toBeEnabled();
  await expect(useAs).toHaveValue('input');
  // the reason is shown in words under the list
  await expect(page.locator('tr.column-controls td[data-column="0"]')).toContainText('Run stops: check its cells');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['Category1']);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#run-error')).toHaveText('Error: DMU <DMU2> has the value -1 for category <Category1>. Values must not be negative. Correct it, or stop using Category1.');
  await cellInput(1, 0).fill('2');
  await expect(page.locator('tr.column-controls td[data-column="0"]')).not.toContainText('Run stops');
  // renaming the column renames the input category
  await page.locator('input[data-kind="header"][data-column="0"]').fill('Labour');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['Labour']);
  // a number is not a valid category name
  await page.locator('input[data-kind="header"][data-column="0"]').fill('12');
  await expect(page.locator('input[data-kind="header"][data-column="0"]')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#data-file-name')).toHaveText('File: none (not saved)');
});

// 60 DMUs, so row 55 is on the second page of 50; one row on each page has no name
for (const value of ['abc', '"8,5"']) {
  test(`a row without a DMU name keeps it empty and marked, and stops the run: ${value}`, async ({ page }) => {
    const rows = Array.from({ length: 60 }, (_, i) => `D${i},1,1`);
    rows[1] = `,${value},1`;
    rows[55] = `,${value},1`;
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile(`DMU,I,O\n${rows.join('\n')}\n`));
    const name = (r: number) => page.locator(`input[data-kind="name"][data-row="${r}"]`);
    const cellInput = (r: number, c: number) => page.locator(`input[data-kind="cell"][data-row="${r}"][data-column="${c}"]`);
    const goTo = (n: number) => page.locator('#data-page').fill(String(n)).then(() => page.locator('#data-page').press('Enter'));
    const expectMarked = async (r: number, marked: boolean) => {
      await expect(name(r)).toHaveValue(marked ? '' : /./);
      await expect(name(r)).toHaveAttribute('aria-invalid', String(marked));
      await expect(name(r)).toHaveAttribute('title', marked ? 'This row has values but no DMU name' : '');
      await expect(name(r).locator('..')).toHaveClass(marked ? 'invalid' : '');
    };

    // loading makes up no name, on either page
    await expectMarked(1, true);
    await expectMarked(0, false);
    await goTo(2);
    await expectMarked(55, true);
    await expect(page.locator('#data-file-name')).toHaveText('File: data.csv');
    await goTo(1);
    await expectMarked(1, true);
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.locator('#run-error')).toContainText('Rows 3 and 57 have no DMU name.');
    // the controls labelled with the message's rows are those of the unnamed rows, on either page
    const expectRow = async (row: number, index: number) => {
      const named = page.getByLabel(`DMU name, row ${row}`, { exact: true });
      await expect(named).toHaveAttribute('data-row', String(index));
      await expect(named).toHaveAttribute('aria-invalid', 'true');
      for (const label of [`row ${row}, I`, `Select row ${row} for removal`]) {
        await expect(page.getByLabel(label, { exact: true })).toHaveAttribute('data-row', String(index));
      }
      await expect(page.locator('tbody tr', { has: named })).toHaveAttribute('aria-rowindextext', String(row));
    };
    await expectRow(3, 1);
    await expect(page.locator('table.data caption')).toHaveText('Data table, rows 2 to 51; 60 rows of data');
    await goTo(2);
    await expectRow(57, 55);
    await expect(page.locator('table.data caption')).toHaveText('Data table, rows 52 to 61; 60 rows of data');
    await goTo(1);

    // a name takes the mark away, and deleting it brings it back
    await name(1).fill('B');
    await expectMarked(1, false);
    await name(1).fill('');
    await expectMarked(1, true);
    // so do removing the row's values and typing one again, which names the row
    await cellInput(1, 0).fill('');
    await expectMarked(1, true);
    await cellInput(1, 1).fill('');
    await expect(name(1)).toHaveAttribute('aria-invalid', 'false');
    await cellInput(1, 1).fill('2');
    await expect(name(1)).toHaveValue('DMU2');
    await expectMarked(1, false);
  });
}

test('a column is an input or an output, and retyping keeps a category\'s marks and restrictions', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1\nA,1,3\nB,4,1\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  const useAs = page.getByRole('combobox', { name: 'Use I1 as' });
  await expect(useAs).toHaveValue('');
  await useAs.selectOption('Output');
  await expect(page.locator('#output-categories th[scope="row"]')).toHaveText(['I1']);
  // the controls are redrawn, and the focus stays on the list
  await useAs.focus();
  await useAs.selectOption('Input');
  await expect(useAs).toHaveValue('input');
  await expect(useAs).toBeFocused();
  await expect(page.locator('#output-categories')).toContainText('None.');
  await openAdvanced(page);
  await page.getByRole('checkbox', { name: 'I1 is non-discretionary' }).check();
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  await page.getByLabel('Enter absolute weight restrictions:').fill('I1 <= 0.5');
  await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
  // retyping a cell passes through an empty cell, and a header through an empty name
  const cellInput = page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]');
  await cellInput.fill('');
  await expect(useAs).toBeEnabled();
  await expect(useAs).toHaveValue('input');
  await cellInput.fill('2');
  const header = page.locator('input[data-kind="header"][data-column="0"]');
  await header.fill('');
  await header.pressSequentially('Labour');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['Labour']);
  await expect(page.getByRole('checkbox', { name: 'Labour is non-discretionary' })).toBeChecked();
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  await expect(page.getByLabel('Enter absolute weight restrictions:')).toHaveValue('Labour <= 0.5');
});

test('a column whose name was a duplicate keeps its marks and restrictions once the other is renamed', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,I1,O1\nA,2,1,3\nB,4,3,2\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  const header = (c: number) => page.locator(`input[data-kind="header"][data-column="${c}"]`);
  await header(1).fill('I2');
  await page.getByRole('combobox', { name: 'Use I1 as' }).selectOption('Input');
  await openAdvanced(page);
  await page.getByRole('checkbox', { name: 'I1 is non-discretionary' }).check();
  // retyping a cell passes through a value the column can't have
  const cellInput = page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]');
  await cellInput.fill('-');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['I1']);
  await cellInput.fill('2');
  await expect(page.getByRole('checkbox', { name: 'I1 is non-discretionary' })).toBeChecked();
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  await page.getByLabel('Enter absolute weight restrictions:').fill('I1 <= 0.5');
  await header(0).fill('Labour');
  await expect(page.getByLabel('Enter absolute weight restrictions:')).toHaveValue('Labour <= 0.5');
  await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Labour is non-discretionary' })).toBeChecked();
});

test('restrictions follow their columns when a new name is a duplicate for a while', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,A,B,O1\nX,2,1,3\nY,4,3,2\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  for (const name of ['A', 'B']) await page.getByRole('combobox', { name: `Use ${name} as`, exact: true }).selectOption('Input');
  await openAdvanced(page);
  await page.getByRole('checkbox', { name: 'A is non-discretionary' }).check();
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  const absolute = page.getByLabel('Enter absolute weight restrictions:');
  await absolute.fill('A <= 0.5\nB <= 0.7');
  const header = (c: number) => page.locator(`input[data-kind="header"][data-column="${c}"]`);
  await header(0).fill('B');
  await header(1).fill('C');
  await expect(absolute).toHaveValue('B <= 0.5\nC <= 0.7');
  await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'B is non-discretionary' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'C is non-discretionary' })).not.toBeChecked();
});

test('chosen columns whose headings are swapped are renamed, and run as a file with the new headings does', async ({ page }) => {
  const rows = 'A,2,5,1\nB,4,2,3\nC,3,3,2\nD,5,6,2\n';
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile(`DMU,I1,I2,O1\n${rows}`));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  const use = (name: string) => page.getByRole('combobox', { name: `Use ${name} as`, exact: true });
  for (const [name, role] of [['I1', 'Input'], ['I2', 'Input'], ['O1', 'Output']] as const) await use(name).selectOption(role);
  await openAdvanced(page);
  await page.getByRole('checkbox', { name: 'I1 is weakly disposable' }).check();
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  const absolute = page.getByLabel('Enter absolute weight restrictions:');
  const ratio = page.getByLabel('Enter price ratio weight restrictions:');
  await absolute.fill('I1 <= 50\nO1 <= 70');
  await ratio.fill('I1/I2 >= 0.01');
  await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
  const header = (c: number) => page.locator(`input[data-kind="header"][data-column="${c}"]`);
  await header(0).fill('O1');
  await expect(header(0).locator('..')).toHaveClass('invalid');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['I1', 'I2']);
  await header(2).fill('I1');
  for (const c of [0, 2]) await expect(header(c).locator('..')).not.toHaveClass('invalid');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['O1', 'I2']);
  await expect(page.locator('#output-categories th[scope="row"]')).toHaveText(['I1']);
  await expect(page.getByRole('checkbox', { name: 'O1 is weakly disposable' })).toBeChecked();
  await expect(absolute).toHaveValue('O1 <= 50\nI1 <= 70');
  await expect(ratio).toHaveValue('O1/I2 >= 0.01');

  await page.getByRole('checkbox', { name: 'O1 is weakly disposable' }).uncheck();
  await page.getByRole('tab', { name: /^Weights editor/ }).click();
  for (const box of [absolute, ratio]) await box.fill('');
  const scores = async () => {
    await runAndWait(page);
    return page.locator('#solution-view tr').evaluateAll((trs) => trs.map((tr) => [...(tr as HTMLTableRowElement).cells].map((c) => c.textContent)).filter((cells) => /^[A-D]$/.test(cells[0] ?? '')));
  };
  const swapped = await scores();
  expect(swapped.length).toBeGreaterThanOrEqual(4);
  expect(new Set(swapped.map((cells) => cells[1])).size).toBeGreaterThan(1);

  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile(`DMU,O1,I2,I1\n${rows}`));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  for (const [name, role] of [['O1', 'Input'], ['I2', 'Input'], ['I1', 'Output']] as const) await use(name).selectOption(role);
  expect(await scores()).toEqual(swapped);
});

test('a chosen column that takes the name of another column does not get its weight restriction, and the page says so once', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,I2,I3,O1\nA,5,10,3,1\nB,8,5,4,1\nC,7,9,2,1\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  for (const [name, role] of [['I1', 'Input'], ['I2', 'Input'], ['O1', 'Output']] as const) await page.getByRole('combobox', { name: `Use ${name} as`, exact: true }).selectOption(role);
  await openAdvanced(page);
  await page.locator('input[name="form"][value="multi"]').check();
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  const absolute = page.getByLabel('Enter absolute weight restrictions:');
  await absolute.fill('I3 <= 0.01\nI1 <= 7');
  const header = (c: number) => page.locator(`input[data-kind="header"][data-column="${c}"]`);
  // letter by letter, the second heading deleted before it is typed
  await header(1).press('End');
  await header(1).press('Backspace');
  await header(1).pressSequentially('3');
  await expect(page.locator('#messages .message')).toHaveCount(0);
  await header(2).press('End');
  for (let i = 0; i < 2; i++) await header(2).press('Backspace');
  await header(2).pressSequentially('I2');
  await expect(page.locator('#messages .message')).toHaveCount(1);
  await expect(page.locator('#messages')).toContainText('The weight restriction <I3 <= 0.01> was left out, because column C is now called I3. Write it again if it is meant for this column.');
  await expect(absolute).toHaveValue('I1 <= 7');
  await runAndWait(page);
  await expect(scoreOfB(page)).toHaveText('1.000000');
  await expect(scoreOf(page, 'C')).toHaveText('0.887097');
  await page.locator('#tab-params').click();
  const saved = await saveParameters(page);
  expect(saved).toContain('<INPUT_CATEGORIES> {I1; I3}');
  expect(saved).toContain('<ABS_WEIGHT_RESTRICTIONS> {I1 <= 7}');
});

test('a restriction on the right name of a mistyped heading is left out when the heading is corrected, and applies once written again', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,Stafff,O1\nA,5,10,1\nB,8,5,1\nC,7,9,1\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  for (const [name, role] of [['I1', 'Input'], ['Stafff', 'Input'], ['O1', 'Output']] as const) await page.getByRole('combobox', { name: `Use ${name} as`, exact: true }).selectOption(role);
  await openAdvanced(page);
  await page.locator('input[name="form"][value="multi"]').check();
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  const absolute = page.getByLabel('Enter absolute weight restrictions:');
  await absolute.fill('Staff <= 0.01');
  const header = page.locator('input[data-kind="header"][data-column="1"]');
  await header.press('End');
  await header.press('Backspace');
  await expect(page.locator('#messages .message')).toHaveCount(1);
  await expect(page.locator('#messages')).toContainText('The weight restriction <Staff <= 0.01> was left out, because column C is now called Staff. Write it again if it is meant for this column.');
  await expect(absolute).toHaveValue('');
  await runAndWait(page);
  await expect(scoreOfB(page)).toHaveText('1.000000');
  await absolute.fill('Staff <= 0.01');
  await runAndWait(page);
  await expect(scoreOfB(page)).toHaveText('0.693750');
  await expect(page.locator('#messages .message')).toHaveCount(0);
});

test('a stopped run keeps the warnings that still apply, and the status says that it stopped', async ({ page }) => {
  await chooseTwoInputs(page);
  await runAndWait(page);
  await expect(page.locator('#status')).toHaveText(/^Solved 1 model in/);
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  await page.getByLabel('Enter absolute weight restrictions:').fill('N <= 5');
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  const header = page.locator('input[data-kind="header"][data-column="1"]');
  await header.fill('N');
  const warning = page.locator('#messages .message', { hasText: 'The weight restriction <N <= 5> was left out' });
  await expect(warning).toHaveCount(1);
  await header.fill('');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#run-error')).toHaveText('Error: Column C is chosen, but it has no heading.');
  await expect(page.locator('#status')).toHaveText('The run stopped with an error.');
  await expect(warning).toHaveCount(1);
  // a run that starts takes them away
  await header.fill('N');
  await runAndWait(page);
  await expect(page.locator('#messages .message')).toHaveCount(0);
});

test('a chosen column takes the name that an edited value of another column frees, and Run solves', async ({ page }) => {
  await chooseTwoInputs(page);
  const use = (name: string) => page.getByRole('combobox', { name: `Use ${name} as` });
  await use('I2').selectOption('Not used');
  const header = page.locator('input[data-kind="header"][data-column="0"]');
  await header.fill('I2');
  await expect(header.locator('..')).toHaveClass('invalid');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['I1']);
  await page.locator('input[data-kind="cell"][data-row="0"][data-column="1"]').fill('x');
  await expect(header.locator('..')).not.toHaveClass('invalid');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['I2']);
  await runAndWait(page);
  await expect(scoreOfB(page)).toHaveText('0.625000');
});

// B is efficient with I2 (1.000000), and not without it (0.625000)
const TWO_INPUTS = 'DMU,I1,I2,O\nA,5,10,1\nB,8,5,1\n';

async function chooseTwoInputs(page: Page): Promise<void> {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile(TWO_INPUTS));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  for (const [name, use] of [['I1', 'Input'], ['I2', 'Input'], ['O', 'Output']] as const) {
    await page.getByRole('combobox', { name: `Use ${name} as` }).selectOption(use);
  }
  await page.locator('input[name="rts"][value="CRS"]').check();
  await page.locator('input[name="rts"][value="VRS"]').uncheck();
}

/** A DMU's score on the Efficiency tab: the cell in its row, in the column of the first model. */
const scoreOf = (page: Page, dmu: string) => page.locator('#solution-view tr', { has: page.getByRole('rowheader', { name: dmu, exact: true }) }).getByRole('cell').first();
const scoreOfB = (page: Page) => scoreOf(page, 'B');

test('a chosen column with a bad value stays chosen and stops the run; unticked, the run leaves it out', async ({ page }) => {
  await chooseTwoInputs(page);
  const i2 = page.locator('input[data-kind="cell"][data-row="0"][data-column="1"]');
  await i2.fill('8,5');
  const useAs = page.getByRole('combobox', { name: 'Use I2 as' });
  await expect(useAs).toHaveValue('input');
  await expect(useAs).toBeEnabled();
  await expect(useAs).toHaveAccessibleDescription('Run stops: check its cells');
  const header = page.locator('input[data-kind="header"][data-column="1"]');
  await expect(header).toHaveAttribute('title', 'This column is chosen and has a value that can\'t be used, so a run stops');
  await expect(header.locator('..')).toHaveClass('invalid');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  const message = 'DMU <A> has <8,5> for category <I2>, which is not a number. Correct it, or stop using I2.';
  await expect(page.locator('#run-error')).toHaveText(`Error: ${message}`);
  await expect(page.getByRole('tab', { name: 'Efficiency', exact: true })).toHaveCount(0);

  // unticked with the keyboard, the list becomes unavailable and the focus moves to the heading
  await useAs.focus();
  await useAs.selectOption('Not used');
  await expect(useAs).toBeDisabled();
  await expect(header).toBeFocused();
  await expect(header).toHaveAttribute('aria-invalid', 'false');
  await runAndWait(page);
  await expect(scoreOfB(page)).toHaveText('0.625000');

  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  await i2.fill('10');
  await useAs.selectOption('Input');
  await runAndWait(page);
  await expect(scoreOfB(page)).toHaveText('1.000000');
});

test('a chosen column keeps its marks and restrictions through a bad value and a bad heading', async ({ page }) => {
  await chooseTwoInputs(page);
  await openAdvanced(page);
  await page.getByRole('checkbox', { name: 'I2 is non-discretionary' }).check();
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  const absolute = page.getByLabel('Enter absolute weight restrictions:');
  await absolute.fill('I2 <= 0.5');
  await page.getByRole('button', { name: 'Validate weight restrictions' }).click();
  await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
  const i2 = page.locator('input[data-kind="cell"][data-row="0"][data-column="1"]');
  const header = page.locator('input[data-kind="header"][data-column="1"]');
  const run = page.getByRole('button', { name: 'Run', exact: true });
  const alert = (text: string) => expect(page.locator('#run-error')).toHaveText(`Error: ${text}`);
  /** The parameters file has the column's role, mark and restriction, under this name. */
  const expectSaved = async (name: string) => {
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save parameters' }).click();
    const saved = strFromU8(await bytesOf(await downloading));
    // a renamed category is written with a space after the semicolon
    expect(saved).toMatch(new RegExp(`<INPUT_CATEGORIES> \\{I1; ?${name}\\}`));
    expect(saved).toContain(`<NON_DISCRETIONARY_CATEGORIES> {${name}}`);
    expect(saved).toContain(`<ABS_WEIGHT_RESTRICTIONS> {${name} <= 0.5}`);
  };

  await i2.fill('-3');
  await run.click();
  await alert('DMU <A> has the value -3 for category <I2>. Values must not be negative. Correct it, or stop using I2.');
  await expectSaved('I2');
  await i2.fill('10');

  await header.fill('');
  await run.click();
  await alert('Column C is chosen, but it has no heading.');
  await expectSaved('I2');
  await header.fill('I1');
  await run.click();
  await alert("Column C is chosen, but its heading <I1> can't be used.");
  await expect(page.locator('tr.column-controls td[data-column="1"]')).toContainText('Run stops: check its name');
  await header.fill('New');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['I1', 'New']);
  await expect(page.getByRole('checkbox', { name: 'New is non-discretionary' })).toBeChecked();
  await expectSaved('New');
});

test('a parameters file keeps a column with a bad value chosen, and names one the data does not have', async ({ page }) => {
  await open(page);
  const params = '<DATA_FILE> {data.csv}\n<INPUT_CATEGORIES> {I1;I9}\n<OUTPUT_CATEGORIES> {O}\n<DEA_FORM> {env}\n<RETURN_TO_SCALE> {CRS}\n<ORIENTATION> {input}\n<NON_DISCRETIONARY_CATEGORIES> {}\n<ABS_WEIGHT_RESTRICTIONS> {I1 <= 0.5}\n<MULTIPLIER_MODEL_TOLERANCE> {0}\n';
  await page.locator('#params-file').setInputFiles([
    { name: 'params.txt', mimeType: 'text/plain', buffer: Buffer.from(params) },
    csvFile('DMU,I1,O\nA,x,1\nB,8,1\n'),
  ]);
  await expect(page.locator('#status')).toHaveText('Loaded parameters from params.txt.');
  const warning = page.getByRole('alert').filter({ hasText: 'not in the data' });
  await expect(warning).toContainText('The parameters name <I9>, which is not in the data.');
  await expect(warning).toContainText('DMU <A> has <x> for category <I1>, which is not a number. Correct it, or stop using I1.');
  await expect(page.getByRole('combobox', { name: 'Use I1 as' })).toHaveValue('input');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['I1']);
  await page.getByRole('tab', { name: 'Weights editor*' }).click();
  await expect(page.getByLabel('Enter absolute weight restrictions:')).toHaveValue('I1 <= 0.5');
});

test('a column of two with one heading can be chosen once the first is removed', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,H,H,O\nA,1,2,3\n'));
  const lists = page.locator('select[data-kind="role"]');
  await expect(lists.nth(0)).toBeEnabled();
  await expect(lists.nth(1)).toBeDisabled();
  await page.locator('#modify-table > summary').click();
  await page.locator('input[data-kind="select-column"][data-column="0"]').check();
  await page.getByRole('button', { name: 'Remove selected columns' }).click();
  await expect(lists.nth(0)).toBeEnabled();
});

test('removing the categorical column clears the choice, also when another column takes its name', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,C,D,O\nA,1,2,3\n'));
  await page.getByRole('combobox', { name: 'Use C as' }).selectOption('Categorical');
  await page.getByRole('combobox', { name: 'Use D as' }).selectOption('Output');
  // D keeps its name while its heading is the categorical column's
  await page.locator('input[data-kind="header"][data-column="1"]').fill('C');
  await page.locator('#modify-table > summary').click();
  await page.locator('input[data-kind="select-column"][data-column="0"]').check();
  await page.getByRole('button', { name: 'Remove selected columns' }).click();
  await expect(page.locator('#output-categories th[scope="row"]')).toHaveText(['C']);
  await expect(page.locator('#categorical')).toHaveText('none');
});

for (const [width, height] of [[1280, 720], [320, 640]] as const) {
  test(`a run error shows beside Run, inside the window, at ${width} by ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await chooseTwoInputs(page);
    const run = page.getByRole('button', { name: 'Run', exact: true });
    const error = page.locator('#run-error');
    await expect(error).toHaveText('');
    await page.locator('input[data-kind="cell"][data-row="0"][data-column="1"]').fill('8,5');
    const before = (await run.boundingBox())!;
    await run.click();
    const message = 'Error: DMU <A> has <8,5> for category <I2>, which is not a number. Correct it, or stop using I2.';
    await expect(error).toHaveText(message);
    await expect(error).toHaveRole('alert');
    // shown and announced once: not in the message area too
    await expect(page.getByRole('alert').filter({ hasText: 'which is not a number' })).toHaveCount(1);
    await expect(error).toBeInViewport({ ratio: 1 });
    // Run has not moved from under the pointer, and the error is just above it
    expect(await run.boundingBox()).toEqual(before);
    const box = (await error.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(before.y);
    expect(before.y - box.y - box.height).toBeLessThan(20);
    // the end of the page can still be scrolled clear of the taller bar
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const footer = (await page.locator('footer').boundingBox())!;
    expect(footer.y + footer.height).toBeLessThanOrEqual((await page.locator('.run-bar').boundingBox())!.y);
  });
}

test('the run error goes when a run starts or the data is replaced', async ({ page }) => {
  await chooseTwoInputs(page);
  const run = page.getByRole('button', { name: 'Run', exact: true });
  const error = page.locator('#run-error');
  const i2 = page.locator('input[data-kind="cell"][data-row="0"][data-column="1"]');
  await i2.fill('-1');
  await run.click();
  await expect(error).toContainText('Values must not be negative.');
  await i2.fill('10');
  await runAndWait(page);
  await expect(error).toHaveText('');
  // an error of the run itself, from the worker, shows there too, and only there
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  for (const name of ['I1', 'I2']) await page.getByRole('combobox', { name: `Use ${name} as` }).selectOption('Not used');
  await run.click();
  await expect(error).toHaveText('Error: Both input and output categories must be specified');
  await expect(page.locator('#messages')).toHaveText('');
  page.on('dialog', (dialog) => void dialog.accept());
  await page.locator('#data-file').setInputFiles(csvFile(TWO_INPUTS));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  await expect(error).toHaveText('');
});

test('a column whose heading a bad value freed can be chosen', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,A,A,O\nX,1,2,3\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  // the first column lets go of the name, so the second's list can be used
  await page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]').fill('x');
  await page.getByRole('combobox', { name: 'Use A as' }).nth(1).selectOption('Input');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['A']);
  // unticking a column whose name another then takes
  await page.getByRole('combobox', { name: 'Use A as' }).nth(1).selectOption('Not used');
  await page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]').fill('1');
  await page.getByRole('combobox', { name: 'Use A as' }).nth(1).selectOption('Input');
  await page.locator('input[data-kind="cell"][data-row="0"][data-column="1"]').fill('x');
  await page.getByRole('combobox', { name: 'Use A as' }).nth(1).selectOption('Not used');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('of the columns that wait for a heading a bad value frees, the first takes it at once, also before a chosen one', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,A,A,A\nX,1,2,3\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  const bad = page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]');
  await bad.fill('x');
  const useA = page.getByRole('combobox', { name: 'Use A as' });
  await expect(useA.nth(1)).toBeEnabled();
  await expect(useA.nth(2)).toBeDisabled();
  await useA.nth(1).selectOption('Input');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['A']);

  // the third is chosen before, and waits for the name: it stays chosen and marked, as in pyDEA
  page.on('dialog', (dialog) => void dialog.accept());
  // the next file has the same heading, and would keep the choice
  await useA.nth(1).selectOption('Not used');
  await page.locator('#data-file').setInputFiles(csvFile('DMU,A,A,X\nQ,1,2,3\n'));
  await page.getByRole('combobox', { name: 'Use X as' }).selectOption('Input');
  await page.locator('input[data-kind="header"][data-column="2"]').fill('A');
  await bad.fill('x');
  await expect(useA.nth(1)).toBeEnabled();
  await expect(useA.nth(2)).toHaveValue('input');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['X']);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#run-error')).toHaveText("Error: Column D is chosen, but its heading <A> can't be used.");
  expect(errors).toEqual([]);
});

const paramsFile = (lines: string) => ({
  name: 'params.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from(`<DATA_FILE> {data.csv}\n<DEA_FORM> {env}\n<RETURN_TO_SCALE> {CRS}\n<ORIENTATION> {input}\n<MULTIPLIER_MODEL_TOLERANCE> {0}\n${lines}`),
});

async function loadBoth(page: Page, params: string, data: string): Promise<void> {
  await open(page);
  await page.locator('#params-file').setInputFiles([paramsFile(params), csvFile(data)]);
  await expect(page.locator('#status')).toHaveText('Loaded parameters from params.txt.');
}

async function saveParameters(page: Page): Promise<string> {
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save parameters' }).click();
  return strFromU8(await bytesOf(await downloading));
}

const NUMBERED = 'DMU,I1,7,O\nA,5,10,1\nB,8,5,1\n';

test('a parameters file that names a repeated heading says which column is used', async ({ page }) => {
  await loadBoth(page, '<INPUT_CATEGORIES> {I1}\n<OUTPUT_CATEGORIES> {O1}\n', 'DMU,I1,O1,I1\nA,2,1,4\nB,4,3,2\n');
  const messages = page.locator('#messages');
  await expect(messages.locator('.message')).toHaveCount(1);
  await expect(messages).toContainText('Columns B and D are both called I1. Column B is used.');
  await expect(page.getByRole('combobox', { name: 'Use I1 as' }).nth(0)).toHaveValue('input');
  await expect(page.getByRole('combobox', { name: 'Use I1 as' }).nth(1)).toHaveValue('');
});

test('a heading that is a number, named by a parameters file, is used as in pyDEA', async ({ page }) => {
  await loadBoth(page, '<INPUT_CATEGORIES> {I1;7}\n<OUTPUT_CATEGORIES> {O}\n', NUMBERED);
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['I1', '7']);
  await expect(page.locator('#messages .message')).toHaveCount(0);
  await runAndWait(page);
  await expect(scoreOfB(page)).toHaveText('1.000000');
  // unticked and ticked again, saved and loaded again
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  const use = page.getByRole('combobox', { name: 'Use 7 as' });
  await use.selectOption('Not used');
  await use.selectOption('Input');
  const saved = await saveParameters(page);
  expect(saved).toMatch(/<INPUT_CATEGORIES> \{I1; ?7\}/);
  await page.locator('#params-file').setInputFiles([{ name: 'params.txt', mimeType: 'text/plain', buffer: Buffer.from(saved) }, csvFile(NUMBERED)]);
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['I1', '7']);
});

test('a loaded column with a number heading is chosen by hand, and solves as in pyDEA; a typed number is refused', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,7,O\nA,5,10,1\nB,8,5,1\nC,6,9,1\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  await expect(page.locator('tr.column-controls td[data-column="1"]')).not.toContainText("Can't use");
  for (const [name, use] of [['I1', 'Input'], ['7', 'Input'], ['O', 'Output']] as const) await page.getByRole('combobox', { name: `Use ${name} as`, exact: true }).selectOption(use);
  await runAndWait(page);
  // pyDEA d285e2f with the same columns ticked: 1.0, 1.0, 0.964912
  await expect(scoreOfB(page)).toHaveText('1.000000');
  await expect(scoreOf(page, 'C')).toHaveText('0.964912');

  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  await page.getByRole('combobox', { name: 'Use I1 as' }).selectOption('Not used');
  await page.locator('input[data-kind="header"][data-column="0"]').fill('8');
  await expect(page.getByRole('combobox', { name: 'Use 8 as' })).toBeDisabled();
  await page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]').fill('4');
  await expect(page.getByRole('combobox', { name: 'Use 8 as' })).toBeDisabled();
});

test('a number heading is categorical, or has marks and restrictions, when a parameters file says so', async ({ page }) => {
  await loadBoth(page, '<INPUT_CATEGORIES> {I1;7}\n<OUTPUT_CATEGORIES> {O}\n<NON_DISCRETIONARY_CATEGORIES> {7}\n<WEAKLY_DISPOSAL_CATEGORIES> {}\n<ABS_WEIGHT_RESTRICTIONS> {7 <= 0.01}\n', NUMBERED);
  await expect(page.locator('#messages .message')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Parameters', exact: true }).first().click();
  await expect(page.locator('#input-categories input:checked')).toHaveCount(1);
  await page.locator('#params-file').setInputFiles([paramsFile('<INPUT_CATEGORIES> {I1}\n<OUTPUT_CATEGORIES> {O}\n<CATEGORICAL_CATEGORY> {7}\n'), csvFile('DMU,I1,7,O\nA,5,1,1\nB,8,2,1\n')]);
  await expect(page.locator('#categorical')).toHaveText('7');
  await runAndWait(page);
});

test('a restriction on a number heading follows its column, not a column headed like its bound', async ({ page }) => {
  await loadBoth(
    page,
    '<INPUT_CATEGORIES> {1;2}\n<OUTPUT_CATEGORIES> {O}\n<ABS_WEIGHT_RESTRICTIONS> {1 <= 2; 2 <= 0.01}\n<PRICE_RATIO_RESTRICTIONS> {1/2 <= 3}\n',
    'DMU,1,2,O\nA,5,10,1\nB,8,5,1\nC,6,9,1\n',
  );
  const headings = page.locator('input[data-kind="header"]');
  await headings.nth(1).fill('Beds');
  await expect(page.getByLabel('Enter absolute weight restrictions:')).toHaveValue('1 <= 2\nBeds <= 0.01');
  await headings.nth(0).fill('Staff');
  const saved = await saveParameters(page);
  expect(saved).toContain('<ABS_WEIGHT_RESTRICTIONS> {Staff <= 2; Beds <= 0.01}');
  expect(saved).toContain('<PRICE_RATIO_RESTRICTIONS> {Staff/Beds <= 3}');
  await expect(page.locator('#messages .message')).toHaveCount(0);
});

test('a heading with ; can be the categorical column a parameters file names, but no input', async ({ page }) => {
  await loadBoth(page, '<INPUT_CATEGORIES> {I1}\n<OUTPUT_CATEGORIES> {O}\n<CATEGORICAL_CATEGORY> {a;b}\n', 'DMU,I1,a;b,O\nA,5,1,1\nB,8,2,1\n');
  await expect(page.locator('#categorical')).toHaveText('a;b');
  const use = page.getByRole('combobox', { name: 'Use a;b as' });
  await expect(use.locator('option[value="input"]')).toBeDisabled();
  await expect(use.locator('option[value="output"]')).toBeDisabled();
});

test('every name of a parameters file that is not used is named', async ({ page }) => {
  await loadBoth(
    page,
    '<INPUT_CATEGORIES> {I1;9;a;b}\n<OUTPUT_CATEGORIES> {O;Z}\n<CATEGORICAL_CATEGORY> {q}\n<NON_DISCRETIONARY_CATEGORIES> {w}\n<WEAKLY_DISPOSAL_CATEGORIES> {X}\n<ABS_WEIGHT_RESTRICTIONS> {nn <= 2}\n',
    'DMU,I1,X,O\nA,5,1,1\nB,8,2,1\n',
  );
  const messages = page.locator('#messages');
  for (const name of ['9', 'a', 'b', 'Z']) await expect(messages).toContainText(`The parameters name <${name}>, which is not in the data.`);
  await expect(messages).toContainText('Category: <q> cannot be chosen as a categorical variable');
  await expect(messages).toContainText('The parameters mark <w> as non-discretionary, but it is not one of their inputs or outputs.');
  await expect(messages).toContainText('The parameters mark <X> as weakly disposable, but it is not one of their inputs or outputs.');
  await expect(messages).toContainText("The weight restriction <nn <= 2> can't be used: There is no column called nn. Run stops until it is corrected or deleted.");
});

test('a run error can be closed, takes little of a small window and can be scrolled with the keyboard', async ({ page }) => {
  // 320 by 256 is 1280 by 1024 at 400% zoom
  await page.setViewportSize({ width: 320, height: 256 });
  await chooseTwoInputs(page);
  await page.locator('input[data-kind="cell"][data-row="0"][data-column="1"]').fill('8,5');
  const run = page.getByRole('button', { name: 'Run', exact: true });
  await run.click();
  const error = page.locator('#run-error');
  const text = error.locator('.run-error-text');
  await expect(text).toContainText('which is not a number');
  expect((await error.boundingBox())!.height).toBeLessThanOrEqual(72);
  expect(await text.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
  await text.focus();
  await page.keyboard.press('End');
  await expect.poll(() => text.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
  await error.getByRole('button', { name: 'Dismiss error' }).press('Enter');
  await expect(error).toHaveText('');
  await expect(run).toBeFocused();
});

test('loading parameters takes a run error away', async ({ page }) => {
  await chooseTwoInputs(page);
  await page.locator('input[data-kind="cell"][data-row="0"][data-column="1"]').fill('x');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#run-error')).toContainText('which is not a number');
  await page.locator('#params-file').setInputFiles([paramsFile('<INPUT_CATEGORIES> {I1}\n<OUTPUT_CATEGORIES> {O}\n')]);
  await expect(page.locator('#status')).toHaveText('Loaded parameters from params.txt.');
  await expect(page.locator('#run-error')).toHaveText('');
});

test('after loading parameters a name goes to the column that is headed by it now', async ({ page }) => {
  await loadBoth(page, '<INPUT_CATEGORIES> {A}\n<OUTPUT_CATEGORIES> {O}\n', 'DMU,A,B,O\nX,1,2,3\n');
  const header = (c: number) => page.locator(`input[data-kind="header"][data-column="${c}"]`);
  await header(0).fill('');
  await header(1).fill('A');
  await page.locator('#params-file').setInputFiles([paramsFile('<INPUT_CATEGORIES> {A}\n<OUTPUT_CATEGORIES> {O}\n')]);
  await expect(page.locator('tr.column-controls select[data-column="1"]')).toHaveValue('input');
  await expect(page.locator('tr.column-controls select[data-column="0"]')).toHaveValue('');
});

test('a worker that fails while a run waits for it shows one message', async ({ page }) => {
  let fail!: () => void;
  const failed = new Promise<void>((resolve) => (fail = resolve));
  await page.route(/solver\.worker.*\.js/, async (route) => {
    await failed;
    await route.abort();
  });
  await page.goto('./');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  fail();
  await expect(page.locator('#status')).toHaveText(/error/i);
  await expect(page.locator('#run-error')).toContainText('The run failed');
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(1);
});

test('one column can be the categorical variable', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1,C1,C2\nA,1,3,1,2\nB,4,1,2,1\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  const useAs = (name: string) => page.getByRole('combobox', { name: `Use ${name} as` });
  await expect(page.locator('#categorical')).toHaveText('none');
  await useAs('C1').selectOption('Categorical');
  await expect(page.locator('#categorical')).toHaveText('C1');
  // choosing another column moves it
  await useAs('C2').selectOption('Categorical');
  await expect(page.locator('#categorical')).toHaveText('C2');
  await expect(useAs('C1')).toHaveValue('');
  // an input or output can't be the categorical variable
  await useAs('C2').selectOption('Input');
  await expect(page.locator('#categorical')).toHaveText('none');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['C2']);
  // retyping a cell keeps the choice, also through a value the column can't have
  await useAs('C1').selectOption('Categorical');
  const cellInput = page.locator('input[data-kind="cell"][data-row="0"][data-column="2"]');
  await cellInput.fill('');
  await expect(page.locator('#categorical')).toHaveText('C1');
  await cellInput.fill('-');
  await expect(page.locator('#categorical')).toHaveText('C1');
  await cellInput.fill('3');
  await expect(page.locator('#categorical')).toHaveText('C1');
});

for (const [role, params] of [
  ['input', '<INPUT_CATEGORIES> {I1;I2}\n<OUTPUT_CATEGORIES> {O1}\n'],
  ['output', '<INPUT_CATEGORIES> {I1}\n<OUTPUT_CATEGORIES> {I2;O1}\n'],
] as const) {
  test(`a parameters file whose categorical variable is also an ${role}: a warning, no choice, and Run solves without it`, async ({ page }) => {
    await loadBoth(page, `${params}<CATEGORICAL_CATEGORY> {I2}\n`, 'DMU,I1,I2,O1\nA,2,1,3\nB,4,2,1\n');
    await expect(page.locator('#messages .message')).toHaveCount(1);
    await expect(page.locator('#messages')).toContainText('Category: <I2> cannot be chosen as a categorical variable');
    await expect(page.locator('#categorical')).toHaveText('none');
    await expect(page.getByRole('combobox', { name: 'Use I2 as' })).toHaveValue(role);
    expect(await saveParameters(page)).toContain('<CATEGORICAL_CATEGORY> {}');
    await runAndWait(page);
    await expect(page.locator('#panel-solution')).not.toContainText('Categorical: I2');
  });
}

test('missing values: a column with empty cells can be chosen, and both options run', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,I2,O1,X\nA,2,5,3,\nB,,2,4,\nC,3,2,5,\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  const useAs = (name: string) => page.getByRole('combobox', { name: `Use ${name} as` });
  await expect(useAs('X')).toBeDisabled();
  await expect(page.locator('tr.column-controls td[data-column="3"]')).toContainText('no data');
  await useAs('I1').selectOption('Input');
  await useAs('I2').selectOption('Input');
  await useAs('O1').selectOption('Output');

  // the control is a labelled group of radio buttons that works with the keyboard
  await openAdvanced(page);
  const group = page.getByRole('group', { name: 'Missing values' });
  const leaveOut = group.getByRole('radio', { name: 'Leave the DMU out' });
  const dummy = group.getByRole('radio', { name: 'Dummy values' });
  await expect(group).toHaveAccessibleDescription(/is not evaluated.*scored without the missing value/);
  await expect(leaveOut).toBeChecked();
  const alerts = page.getByRole('alert');
  const run = async () => {
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.locator('#status')).toHaveText(/^Solved 1 model in/);
  };
  await run();
  await expect(alerts.filter({ hasText: '1 DMU(s) left out because of missing values: B (no value for I1)' })).toBeVisible();
  await page.getByRole('tab', { name: 'Efficiency', exact: true }).click();
  await expect(page.locator('#solution-view').getByRole('rowheader', { name: 'B', exact: true })).toHaveCount(0);
  await expect(page.locator('#solution-view')).not.toContainText('Missing values');

  await page.getByRole('tab', { name: 'Parameters', exact: true }).first().click();
  await leaveOut.focus();
  await page.keyboard.press('ArrowRight');
  await expect(dummy).toBeChecked();
  await run();
  await expect(alerts.filter({ hasText: '1 missing value(s) replaced by dummy values' })).toBeVisible();
  await expect(alerts.filter({ hasText: 'left out because' })).toHaveCount(0);
  await expect(page.locator('#solution-view').getByRole('rowheader', { name: 'B', exact: true })).toHaveCount(1);
  // the last column of the scores says which DMUs lack which values
  await expect(page.locator('#solution-view').getByRole('columnheader', { name: 'Missing values', exact: true })).toBeVisible();
  await expect(page.locator('#solution-view').getByRole('row', { name: /^B / }).getByRole('cell').last()).toHaveText('No value for I1');
});

test('the boxes to select rows and columns show with the Remove buttons', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,I2,O1\nA,1,2,3\nB,4,5,1\nC,2,2,2\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  const rowBox = page.getByRole('checkbox', { name: 'Select B for removal' });
  const columnBox = page.getByRole('checkbox', { name: 'Select I2 for removal' });
  await expect(rowBox).toBeHidden();
  await expect(columnBox).toBeHidden();
  await page.locator('#modify-table > summary').click();
  await expect(rowBox).toBeVisible();
  await rowBox.check();
  await columnBox.check();
  await page.getByRole('button', { name: 'Remove selected rows' }).click();
  await page.getByRole('button', { name: 'Remove selected columns' }).click();
  await expect(page.locator('input[data-kind="name"]').first()).toHaveValue('A');
  await expect(page.locator('input[data-kind="name"]').nth(1)).toHaveValue('C');
  await expect(page.locator('input[data-kind="header"]')).toHaveCount(2);
  // the box above the row boxes selects every row on the page
  await page.getByRole('checkbox', { name: 'Select all rows on this page for removal' }).check();
  await expect(page.getByRole('checkbox', { name: 'Select C for removal' })).toBeChecked();
  await page.locator('#modify-table > summary').click();
  await expect(page.getByRole('checkbox', { name: 'Select C for removal' })).toBeHidden();
  // closing the panel clears the selection
  await page.locator('#modify-table > summary').click();
  await expect(page.getByRole('checkbox', { name: 'Select C for removal' })).not.toBeChecked();
  // the Parameters tab points to the list, not to boxes
  await expect(page.locator('#input-categories')).toContainText('Choose Input in the Use column as row');
});

test('options follow pyDEA\'s rules', async ({ page }) => {
  await open(page);
  const option = (name: string, value: string) => page.locator(`input[name="${name}"][value="${value}"]`);
  await expect(option('rts', 'VRS')).toBeChecked();
  await expect(option('orientation', 'non')).toBeDisabled();
  // the last returns to scale stays ticked
  await option('rts', 'VRS').click();
  await expect(option('rts', 'VRS')).toBeChecked();
  await openAdvanced(page);
  await option('form', 'multi').check();
  await expect(option('flag', 'MAXIMIZE_SLACKS')).toBeDisabled();
  await option('measure', 'SBM').check();
  await expect(option('form', 'env')).toBeChecked();
  await expect(option('form', 'multi')).toBeDisabled();
  await expect(option('flag', 'USE_SUPER_EFFICIENCY')).toBeDisabled();
  await expect(option('orientation', 'non')).toBeEnabled();
  await option('orientation', 'non').check();
  await option('measure', 'radial').check();
  await expect(option('orientation', 'input')).toBeChecked();
  await expect(option('flag', 'MAXIMIZE_SLACKS')).toBeEnabled();
});

test('the weights editor marks bad lines, and the parameters file has every line', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(pydeaData('DEA_example2_data.csv'));
  await expect(page.locator('#status')).toHaveText(/^Loaded DEA_example2_data\.csv/);
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  await page.getByLabel('Enter absolute weight restrictions:').fill('I1 <= 0.6\nNope >= 1\nI1/I2 <= 5');
  await page.getByRole('button', { name: 'Validate weight restrictions' }).click();
  const errors = page.locator('#weights-ABS_WEIGHT_RESTRICTIONS-errors li');
  await expect(errors).toHaveText([
    'Line 2: There is no column called Nope.',
    'Line 3: This is a price ratio. Move it to the price ratio restrictions.',
  ]);
  await expect(page.locator('#weights-warning')).toHaveText(NOTICE);
  await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save parameters' }).click();
  const text = strFromU8(await bytesOf(await downloading));
  expect(text).toContain('<ABS_WEIGHT_RESTRICTIONS> {I1 <= 0.6; Nope >= 1; I1/I2 <= 5}\n');
  expect(text).toContain('<DATA_FILE> {DEA_example2_data.csv}\n');
});

/** Data with a column I3 that is not chosen, and one that can't be used, as well as the inputs and output of a run. */
async function chooseOfFive(page: Page): Promise<void> {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,I2,I3,Notes,O1\nA,5,10,3,x,1\nB,8,5,4,y,1\nC,7,9,2,z,1\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  for (const [name, role] of [['I1', 'Input'], ['I2', 'Input'], ['O1', 'Output']] as const) await page.getByRole('combobox', { name: `Use ${name} as`, exact: true }).selectOption(role);
  await page.getByRole('tab', { name: 'Weights editor' }).click();
}

test('a run stops when weight restrictions cannot be used, names each, and keeps every line', async ({ page }) => {
  await chooseOfFive(page);
  const absolute = page.getByLabel('Enter absolute weight restrictions:');
  const typed = 'Staf <= 0.05\nI1 <= 5\nI3 <= 1\nNotes >= 0';
  await absolute.fill(typed);
  const errors = page.locator('#weights-ABS_WEIGHT_RESTRICTIONS-errors li');
  const marked = ['Line 1: There is no column called Staf.', 'Line 3: I3 is not chosen as an input or output.', 'Line 4: Notes is not chosen as an input or output.'];
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  const error = page.locator('#run-error');
  await expect(error).toHaveAttribute('role', 'alert');
  await expect(error.locator('.run-error-text')).toBeVisible();
  // one line on the screen for each restriction, so not only in the text
  expect(await error.locator('.run-error-text').innerText()).toBe(
    [
      "Error: 3 weight restrictions can't be used. Correct or delete them, then run again.",
      'Absolute <Staf <= 0.05>: There is no column called Staf.',
      'Absolute <I3 <= 1>: I3 is not chosen as an input or output.',
      'Absolute <Notes >= 0>: Notes is not chosen as an input or output.',
    ].join('\n'),
  );
  await expect(page.locator('#status')).toHaveText('The run stopped with an error.');
  await expect(page.getByRole('tab', { name: 'Efficiency', exact: true })).toHaveCount(0);
  await expect(absolute).toHaveValue(typed);
  await expect(errors).toHaveText(marked);
  await expect(page.locator('#weights-warning')).toHaveText(NOTICE);
  // the button marks the same lines
  await absolute.fill('I1 <= 5');
  await page.getByRole('button', { name: 'Validate weight restrictions' }).click();
  await expect(errors).toHaveCount(0);
  await expect(page.locator('#status')).toHaveText('The weight restrictions are valid.');
  await expect(page.locator('#weights-warning')).toBeEmpty();
  await absolute.fill(typed);
  await page.getByRole('button', { name: 'Validate weight restrictions' }).click();
  await expect(errors).toHaveText(marked);
  await expect(page.locator('#status')).toHaveText("Some weight restrictions can't be used.");
  // corrected, the run solves and the error goes
  await absolute.fill('I1 <= 5');
  await runAndWait(page);
  await expect(error).toBeEmpty();
});

test('a run without an input or output asks for them, not for other weight restrictions', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1\nA,2,1\nB,4,3\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  await page.getByRole('combobox', { name: 'Use I1 as' }).selectOption('Input');
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  await page.getByLabel('Enter absolute weight restrictions:').fill('O1 <= 5');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#run-error')).toHaveText('Error: Both input and output categories must be specified');
  await expect(page.locator('#weights-ABS_WEIGHT_RESTRICTIONS-errors li')).toHaveCount(0);
  await expect(page.locator('#weights-warning')).toBeEmpty();
});

test('weight restrictions go with their data, and stay when only the options are loaded', async ({ page }) => {
  await open(page);
  const status = page.locator('#status');
  const absolute = page.getByLabel('Enter absolute weight restrictions:');
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1\nA,2,1\nB,4,3\n'));
  await expect(status).toHaveText(/^Loaded data\.csv/);
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  await absolute.fill('I1 <= 0.5\nnot a restriction');
  // typed lines that are not validated yet survive loading options without data
  await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
  await page.getByLabel('Load without data').check();
  await page.locator('#params-file').setInputFiles({ name: 'p.txt', mimeType: 'text/plain', buffer: Buffer.from('<RETURN_TO_SCALE> {CRS}\n<DEA_FORM> {env}\n<ORIENTATION> {input}\n') });
  await expect(status).toHaveText('Loaded parameters from p.txt.');
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  await expect(absolute).toHaveValue('I1 <= 0.5\nnot a restriction');
  await page.getByRole('button', { name: 'Validate weight restrictions' }).click();
  await expect(page.locator('#weights-warning')).not.toBeEmpty();
  // other data: the old restrictions and their errors are gone, though the category name is the same, because no column is chosen
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1\nX,10,2\nY,20,7\n'));
  await expect(status).toHaveText(/2 DMUs/);
  await expect(absolute).toHaveValue('');
  await expect(page.locator('#weights-warning')).toBeEmpty();
});

test.describe('choices when another file is loaded', () => {
  const WARDS = 'DMU,Staff,Beds,Nurses,Patients,Site\nA,20,15,7,10,1\nB,19,13,5,15,1\nC,25,16,9,16,2\nD,27,17,8,12,2\n';
  // the same columns in another order, one more, and another value
  const CORRECTED = 'DMU,Patients,Site,Nurses,Extra,Beds,Staff\nA,10,1,7,1,15,22\nB,15,1,5,1,13,19\nC,16,2,9,1,16,25\nD,12,2,8,1,17,27\n';
  const OTHER_HEADINGS = 'DMU,X,Y\nQ,1,2\nR,2,2\n';
  const file = (data: string, name = 'new.csv') => ({ ...csvFile(data), name });
  const inputs = (page: Page) => page.locator('#input-categories th[scope="row"]');
  const outputs = (page: Page) => page.locator('#output-categories th[scope="row"]');
  const messages = (page: Page) => page.locator('#messages .message');
  // two restrictions on a line, and a line that is not stored before it is validated or run
  const TYPED = 'Staff <= 0.5; Beds <= 0.5\n\nNurses <= 9';

  /** Loads WARDS and makes every kind of choice, with restrictions that are typed and not validated. */
  async function chooseAll(page: Page, typed = TYPED): Promise<void> {
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile(WARDS));
    await expect(page.locator('#status')).toHaveText('Loaded data.csv: 4 DMUs.');
    for (const [name, use] of [['Staff', 'Input'], ['Beds', 'Input'], ['Nurses', 'Input'], ['Patients', 'Output'], ['Site', 'Categorical']] as const) await roleList(page, name).selectOption(use);
    await page.locator('input[name="rts"][value="CRS"]').check();
    await openAdvanced(page);
    await page.getByLabel('Beds is non-discretionary').check();
    await page.getByLabel('Nurses is weakly disposable').check();
    await absoluteBox(page).evaluate((box, text) => {
      (box as HTMLTextAreaElement).value = text;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }, typed);
  }

  async function load(page: Page, data: string, name = 'new.csv'): Promise<void> {
    await page.locator('#data-file').setInputFiles(file(data, name));
    await expect(page.locator('#status')).toHaveText(new RegExp(`^Loaded ${name}`));
  }

  test('a corrected file keeps them all, and runs as it does with a parameters file', async ({ page }) => {
    await chooseAll(page);
    await load(page, CORRECTED);
    await expect(messages(page)).toHaveText(['Note: Kept your choices for Staff, Beds, Nurses and 2 more.×']);
    await expect(inputs(page)).toHaveText(['Staff', 'Beds', 'Nurses']);
    await expect(outputs(page)).toHaveText(['Patients']);
    await expect(page.locator('#categorical')).toHaveText('Site');
    for (const [name, use] of [['Staff', 'input'], ['Beds', 'input'], ['Nurses', 'input'], ['Patients', 'output'], ['Site', 'categorical'], ['Extra', '']] as const) await expect(roleList(page, name)).toHaveValue(use);
    await expect(page.getByLabel('Beds is non-discretionary')).toBeChecked();
    await expect(page.getByLabel('Nurses is weakly disposable')).toBeChecked();
    await expect(absoluteBox(page)).toHaveValue(TYPED);
    await expect(page.locator('#weights-warning')).toBeEmpty();
    await expect(page.locator('input[name="rts"][value="CRS"]')).toBeChecked();
    await expect(page.locator('#data-file-name')).toHaveText('File: new.csv');
    const saved = await saveParameters(page);
    expect(valueIn(saved, 'DATA_FILE')).toBe('new.csv');
    expect(valueIn(saved)).toBe('Staff <= 0.5; Beds <= 0.5; Nurses <= 9');
    expect(valueIn(saved, 'NON_DISCRETIONARY_CATEGORIES')).toBe('Beds');
    expect(valueIn(saved, 'WEAKLY_DISPOSAL_CATEGORIES')).toBe('Nurses');
    const kept = await scoresOf(page);
    expect(Object.keys(kept)).toEqual(['A', 'B', 'C', 'D']);

    await open(page);
    await page.locator('#params-file').setInputFiles([{ name: 'params.txt', mimeType: 'text/plain', buffer: Buffer.from(saved) }, file(CORRECTED)]);
    await expect(page.locator('#status')).toHaveText('Loaded parameters from params.txt.');
    expect(await scoresOf(page)).toEqual(kept);
  });

  test('a column that is missing is named, and its restriction stays and stops the run', async ({ page }) => {
    await chooseAll(page);
    await roleList(page, 'Site').selectOption('Not used');
    await load(page, 'DMU,Staff,Beds,Patients\nA,22,15,10\nB,19,13,15\nC,25,16,16\nD,27,17,12\n');
    await expect(messages(page)).toHaveText(['Warning: Kept your choices for Staff, Beds and Patients. Not in this file: Nurses.×']);
    await expect(inputs(page)).toHaveText(['Staff', 'Beds']);
    await expect(page.getByLabel('Beds is non-discretionary')).toBeChecked();
    await expect(absoluteBox(page)).toHaveValue(TYPED);
    await expect(absoluteErrors(page)).toHaveText(['Line 3: There is no column called Nurses.']);
    await expect(page.locator('#weights-warning')).toHaveText(NOTICE);
    await expectStopped(page, `${ONE_UNUSABLE}Absolute <Nurses <= 9>: There is no column called Nurses.`);
    await page.locator('#tab-weights').click();
    await absoluteBox(page).fill('Staff <= 0.5; Beds <= 0.5');
    await runAndWait(page);

    // a later file takes the message away
    await load(page, OTHER_HEADINGS);
    await expect(messages(page)).toHaveCount(0);
  });

  test('a missing categorical column is named too', async ({ page }) => {
    await chooseAll(page, '');
    await load(page, 'DMU,Staff,Patients\nA,22,10\nB,19,15\n');
    await expect(messages(page)).toHaveText(['Warning: Kept your choices for Staff and Patients. Not in this file: Beds, Nurses and Site.×']);
    await expect(page.locator('#categorical')).toHaveText('none');
  });

  test('without a chosen column in the new file, all are cleared, and the options stay', async ({ page }) => {
    await chooseAll(page);
    await load(page, OTHER_HEADINGS);
    await expect(messages(page)).toHaveCount(0);
    await expect(inputs(page)).toHaveCount(0);
    await expect(outputs(page)).toHaveCount(0);
    await expect(page.locator('#categorical')).toHaveText('none');
    await expect(absoluteBox(page)).toHaveValue('');
    await expect(page.locator('#weights-warning')).toBeEmpty();
    await expect(page.locator('input[name="rts"][value="CRS"]')).toBeChecked();
    // nothing of them is left for a file that has the headings again
    await load(page, WARDS);
    await expect(inputs(page)).toHaveCount(0);
    await expect(absoluteBox(page)).toHaveValue('');
    const saved = await saveParameters(page);
    for (const name of ['INPUT_CATEGORIES', 'OUTPUT_CATEGORIES', 'CATEGORICAL_CATEGORY', 'NON_DISCRETIONARY_CATEGORIES', 'WEAKLY_DISPOSAL_CATEGORIES', 'ABS_WEIGHT_RESTRICTIONS']) expect(valueIn(saved, name)).toBe('');
  });

  test('a parameters file with its data, an example and Clear all keep nothing', async ({ page }) => {
    await chooseAll(page);
    await page.locator('#params-file').setInputFiles([paramsFile('<DATA_FILE> {new.csv}\n<INPUT_CATEGORIES> {Staff}\n<OUTPUT_CATEGORIES> {Patients}\n'), file(CORRECTED)]);
    await expect(page.locator('#status')).toHaveText('Loaded parameters from params.txt.');
    await expect(messages(page)).toHaveCount(0);
    await expect(inputs(page)).toHaveText(['Staff']);
    await expect(page.locator('#categorical')).toHaveText('none');
    await expect(absoluteBox(page)).toHaveValue('');

    page.on('dialog', (dialog) => void dialog.accept());
    await page.locator('#modify-table > summary').click();
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(inputs(page)).toHaveCount(0);
    await expect(messages(page)).toHaveCount(0);
    await load(page, 'DMU,I1,O1\nA,1,2\nB,2,2\n');
    await expect(messages(page)).toHaveCount(0);
    await roleList(page, 'I1').selectOption('Output');
    await chooseExample(page, 'page181');
    await expect(page.locator('#status')).toHaveText(/^Loaded the example Hospitals/);
    await expect(messages(page)).toHaveCount(0);
    await expect(outputs(page)).not.toHaveText(['I1']);
  });

  test('the message goes when a parameters file replaces the choices, and stays when it is loaded without data', async ({ page }) => {
    await chooseAll(page, '');
    await load(page, CORRECTED);
    await expect(messages(page)).toHaveCount(1);
    const params = paramsFile('<DATA_FILE> {new.csv}\n<INPUT_CATEGORIES> {Staff}\n<OUTPUT_CATEGORIES> {Patients}\n');
    const withoutData = page.getByLabel('Load without data');
    await withoutData.check();
    await page.locator('#params-file').setInputFiles([params]);
    await expect(page.locator('#status')).toHaveText('Loaded parameters from params.txt.');
    await expect(inputs(page)).toHaveText(['Staff', 'Beds', 'Nurses']);
    await expect(messages(page)).toHaveCount(1);
    await withoutData.uncheck();
    await page.locator('#params-file').setInputFiles([params]);
    await expect(inputs(page)).toHaveText(['Staff']);
    await expect(messages(page)).toHaveCount(0);
  });

  test('a file that is not loaded changes nothing', async ({ page }) => {
    const answers: boolean[] = [];
    page.on('dialog', (dialog) => void (answers.shift() ? dialog.accept() : dialog.dismiss()));
    await chooseAll(page, `${TYPED}\nhalf typed`);
    const expectKept = async () => {
      await expect(page.locator('#status')).toHaveText('Ready.');
      await expect(page.locator('#data-file-name')).toHaveText(/^File: data\.csv/);
      await expect(inputs(page)).toHaveText(['Staff', 'Beds', 'Nurses']);
      await expect(page.locator('#categorical')).toHaveText('Site');
      await expect(page.getByLabel('Beds is non-discretionary')).toBeChecked();
      await expect(absoluteBox(page)).toHaveValue(`${TYPED}\nhalf typed`);
      await expect(page.locator('#weights-warning')).toBeEmpty();
      await expect(page.locator('#messages')).not.toContainText('Kept your choices');
    };
    await page.locator('#data-file').setInputFiles(file('no workbook', 'bad.xlsx'));
    await expect(messages(page)).toHaveCount(1);
    await expectKept();
    await page.locator('#data-file').setInputFiles(file('DMU;Staff;Other\nA;1.234;987\nB;2.000;1.500\n'));
    await page.getByRole('dialog', { name: 'Decimal mark' }).getByRole('button', { name: 'Cancel' }).click();
    await expectKept();
    await page.locator('#data-file').setInputFiles(file('Wards 2025,,\nDMU,Staff,Other\nA,1,2\n'));
    await page.getByRole('dialog', { name: 'Title above the headings' }).getByRole('button', { name: 'Cancel' }).click();
    await expectKept();
    // the question about edits that are not saved
    await page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]').fill('21');
    answers.push(false);
    await page.locator('#data-file').setInputFiles(file(CORRECTED));
    await expect.poll(() => answers.length).toBe(0);
    await expect(page.locator('#data-file-name')).toHaveText('File: data.csv*');
    await expectKept();
  });

  test('a kept column with a bad value stays chosen and is marked, and of two with its heading the first usable one is used', async ({ page }) => {
    await chooseAll(page, 'Staff <= 0.5');
    await roleList(page, 'Site').selectOption('Not used');
    await load(page, 'DMU,Staff,Beds,Staff,Nurses,Patients\nA,x,-2,22,7,10\nB,19,13,19,5,15\n');
    await expect(messages(page)).toHaveCount(1);
    await expect(messages(page).locator('div > div')).toHaveText([
      'Kept your choices for Staff, Beds, Nurses and 1 more.',
      'Columns B and D are both called Staff. Column D is used.',
      'DMU <A> has the value -2.0 for category <Beds>. Values must not be negative. Correct it, or stop using Beds.',
    ]);
    const lists = page.locator('select[data-kind="role"]');
    await expect(lists.nth(0)).toHaveValue('');
    await expect(lists.nth(2)).toHaveValue('input');
    await expect(roleList(page, 'Beds')).toHaveValue('input');
    await expect(roleList(page, 'Beds')).toHaveAccessibleDescription('Run stops: check its cells');
    await expectStopped(page, 'DMU <A> has the value -2.0 for category <Beds>. Values must not be negative. Correct it, or stop using Beds.');
  });

  test('spaces around a heading do not count, and capitals and spaces inside it do', async ({ page }) => {
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile('DMU,Staff,Day cases,Patients\nA,2,3,4\nB,3,4,4\n'));
    for (const [name, use] of [['Staff', 'Input'], ['Day cases', 'Input'], ['Patients', 'Output']] as const) await roleList(page, name).selectOption(use);
    await load(page, 'DMU,staff,Day  cases,  Patients ,\nA,2,3,4,\nB,3,4,4,\n');
    await expect(messages(page)).toHaveText(['Warning: Kept your choices for Patients. Not in this file: Staff and Day cases.×']);
    await expect(inputs(page)).toHaveCount(0);
    await expect(outputs(page)).toHaveText(['Patients']);
  });

  test('the results stay up to date when the same data is loaded again, and the notice is not written', async ({ page }) => {
    await chooseAll(page, 'Staff <= 0.5');
    await runAndWait(page);
    const notice = page.locator('#solution-notice');
    await expect(notice).toHaveText('');
    await notice.evaluate((element) => {
      new MutationObserver(() => ((element as HTMLElement).dataset.written = 'yes')).observe(element, { childList: true, characterData: true, subtree: true });
    });
    await load(page, WARDS);
    await expect(messages(page)).toHaveCount(1);
    await expect(notice).toHaveText('');
    await expect(notice).not.toHaveAttribute('data-written');
    await load(page, CORRECTED);
    await expect(notice).toContainText('You changed the data after this run.');
  });

  test('a typed option that cannot be used stays as it was typed', async ({ page }) => {
    await chooseAll(page, '');
    await page.locator('#tolerance').fill('0,1');
    await load(page, CORRECTED);
    await expect(page.locator('#tolerance')).toHaveValue('0,1');
    await expect(messages(page)).toHaveCount(1);
  });
});

test('the warning about a saved restriction that cannot be used goes when other data is loaded', async ({ page }) => {
  await chooseOfFive(page);
  await page.getByLabel('Enter absolute weight restrictions:').fill('Staf <= 1');
  await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
  const warning = page.getByRole('alert').filter({ hasText: 'There is no column called Staf.' });
  await saveParameters(page);
  await expect(warning).toBeVisible();
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1\nX,10,2\nY,20,7\n'));
  await expect(page.locator('#status')).toHaveText(/2 DMUs/);
  await expect(warning).toHaveCount(0);
});

/** The data of the pyDEA issues on lost restrictions, in the multiplier form with CRS and input orientation. */
const ISSUE_DATA = 'DMU,I1,I2,O1\nA,2,5,1\nB,4,2,3\nC,3,3,2\nD,6,1,4\n';
const MULTIPLIER = '<DEA_FORM> {multi}\n<RETURN_TO_SCALE> {CRS}\n<ORIENTATION> {input}\n<MULTIPLIER_MODEL_TOLERANCE> {0}\n';
const absoluteBox = (page: Page) => page.getByLabel('Enter absolute weight restrictions:');
const ratioBox = (page: Page) => page.getByLabel('Enter price ratio weight restrictions:');
const absoluteErrors = (page: Page) => page.locator('#weights-ABS_WEIGHT_RESTRICTIONS-errors li');
const heading = (page: Page, column: number) => page.locator(`input[data-kind="header"][data-column="${column}"]`);
const roleList = (page: Page, name: string) => page.getByRole('combobox', { name: `Use ${name} as`, exact: true });
const validate = (page: Page) => page.getByRole('button', { name: 'Validate weight restrictions' }).click();
const cannotBeUsed = (line: string, why: string) => `The weight restriction <${line}> can't be used: ${why} Run stops until it is corrected or deleted.`;

/** Loads data with its inputs and outputs, and opens the weights editor. */
async function openWithChoices(page: Page, data = ISSUE_DATA, inputs = 'I1;I2', output = 'O1', more = ''): Promise<void> {
  await loadBoth(page, `<INPUT_CATEGORIES> {${inputs}}\n<OUTPUT_CATEGORIES> {${output}}\n${MULTIPLIER}${more}`, data);
  await page.locator('#tab-weights').click();
}

/** Runs, and returns the scores as shown, by DMU. */
async function scoresOf(page: Page): Promise<Record<string, string>> {
  await runAndWait(page);
  const rows = await page.locator('#solution-view tr').evaluateAll((trs) => trs.map((tr) => [...(tr as HTMLTableRowElement).cells].map((c) => c.textContent ?? '')));
  return Object.fromEntries(rows.filter(([name]) => /^[A-D]$/.test(name ?? '')).map(([name, score]) => [name!, score!]));
}

/** Presses Run, which must stop with this message and solve nothing. */
async function expectStopped(page: Page, message: string): Promise<void> {
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#run-error')).toHaveText(`Error: ${message}`);
  await expect(page.locator('#status')).toHaveText('The run stopped with an error.');
}
const ONE_UNUSABLE = "1 weight restriction can't be used. Correct or delete it, then run again.\n";

/** The value of a parameter as it is written in a saved file. */
const valueIn = (file: string, name = 'ABS_WEIGHT_RESTRICTIONS') => new RegExp(`^<${name}> \\{(.*)\\}\\r?$`, 'm').exec(file)?.[1];

for (const validated of [false, true]) {
  test(`a typed restriction stays when another heading changes, ${validated ? '' : 'not '}validated (pyDEA issue 42)`, async ({ page }) => {
    await openWithChoices(page);
    await absoluteBox(page).fill('I2 <= 0.01');
    if (validated) await validate(page);
    await heading(page, 0).fill('Staff');
    await expect(absoluteBox(page)).toHaveValue('I2 <= 0.01');
    expect(await scoresOf(page)).toEqual({ A: '0.666667', B: '1.000000', C: '0.888889', D: '0.906667' });
    await expect(absoluteBox(page)).toHaveValue('I2 <= 0.01');
  });
}

test('a restriction keeps its name and is not lost when its column is renamed while it is not chosen (pyDEA issue 37)', async ({ page }) => {
  await openWithChoices(page);
  await absoluteBox(page).fill('I2 <= 0.01');
  expect((await scoresOf(page)).D).toBe('0.906667');
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  await roleList(page, 'I2').selectOption('Not used');
  await expectStopped(page, `${ONE_UNUSABLE}Absolute <I2 <= 0.01>: I2 is not chosen as an input or output.`);
  await expect(absoluteBox(page)).toHaveValue('I2 <= 0.01');
  // no restriction follows a column that is not chosen
  await heading(page, 1).fill('X');
  await expect(absoluteBox(page)).toHaveValue('I2 <= 0.01');
  await roleList(page, 'X').selectOption('Input');
  await expectStopped(page, `${ONE_UNUSABLE}Absolute <I2 <= 0.01>: There is no column called I2.`);
  await absoluteBox(page).fill('X <= 0.01');
  expect((await scoresOf(page)).D).toBe('0.906667');
});

test('a restriction with its column on the right follows a heading that is a number (pyDEA issue 57)', async ({ page }) => {
  await openWithChoices(page, 'DMU,1,2,O\nA,5,10,1\nB,8,5,1\nC,6,9,1\n', '1;2', 'O');
  await absoluteBox(page).fill('0.05 >= 1');
  const scores = { A: '0.775000', B: '1.000000', C: '0.788889' };
  expect(await scoresOf(page)).toEqual(scores);
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  await heading(page, 0).fill('Staff');
  await expect(absoluteBox(page)).toHaveValue('0.05 >= Staff');
  expect(await scoresOf(page)).toEqual(scores);
});

test('loading parameters shows every restriction, marks those that cannot be used and warns; Run stops on them', async ({ page }) => {
  await openWithChoices(
    page,
    'DMU,I1,I2,O1,O1\nA,2,x,1,1\nB,4,2,3,1\n',
    'I1;I2;I9',
    'O1',
    '<ABS_WEIGHT_RESTRICTIONS> {Beds <= 1; I1 <= 5}\n<VIRTUAL_WEIGHT_RESTRICTIONS> {I2 >= 0.1; nonsense; O1 <= 7}\n<PRICE_RATIO_RESTRICTIONS> {I1/I2 >= 0.1; I1 <= 5}\n',
  );
  // one warning, in this order
  await expect(page.locator('#messages .message > div > div')).toHaveText([
    'The parameters name <I9>, which is not in the data.',
    cannotBeUsed('Beds <= 1', 'There is no column called Beds.'),
    cannotBeUsed('nonsense', 'Unexpected constraint type, supported types >= and <=.'),
    cannotBeUsed('I1 <= 5', 'This is not a price ratio. Move it to the absolute or virtual restrictions.'),
    'Columns D and E are both called O1. Column D is used.',
    'DMU <A> has <x> for category <I2>, which is not a number. Correct it, or stop using I2.',
  ]);
  const boxes: [string, string, string][] = [
    ['ABS_WEIGHT_RESTRICTIONS', 'Beds <= 1\nI1 <= 5', 'Line 1: There is no column called Beds.'],
    ['VIRTUAL_WEIGHT_RESTRICTIONS', 'I2 >= 0.1\nnonsense\nO1 <= 7', 'Line 2: Unexpected constraint type, supported types >= and <='],
    ['PRICE_RATIO_RESTRICTIONS', 'I1/I2 >= 0.1\nI1 <= 5', 'Line 2: This is not a price ratio. Move it to the absolute or virtual restrictions.'],
  ];
  const expectShown = async () => {
    for (const [kind, text, error] of boxes) {
      await expect(page.locator(`#weights-${kind}`)).toHaveValue(text);
      await expect(page.locator(`#weights-${kind}`)).toHaveAttribute('aria-invalid', 'true');
      await expect(page.locator(`#weights-${kind}-errors li`)).toHaveText([error]);
    }
    await expect(page.locator('#weights-warning')).toHaveText(NOTICE);
  };
  await expectShown();
  await page.locator('input[data-kind="cell"][data-row="0"][data-column="1"]').fill('5');
  for (let i = 0; i < 2; i++) {
    await expectStopped(
      page,
      "3 weight restrictions can't be used. Correct or delete them, then run again.\n" +
        'Absolute <Beds <= 1>: There is no column called Beds.\n' +
        'Virtual <nonsense>: Unexpected constraint type, supported types >= and <=\n' +
        'Price ratio <I1 <= 5>: This is not a price ratio. Move it to the absolute or virtual restrictions.',
    );
    await expectShown();
  }
});

test('validated lines that cannot be used stay after an unrelated rename, and Run stops on them', async ({ page }) => {
  await openWithChoices(page);
  await absoluteBox(page).fill('Staf <= 0.05\nI1 <= 5');
  await validate(page);
  await heading(page, 1).fill('X');
  for (let i = 0; i < 2; i++) {
    await expect(absoluteBox(page)).toHaveValue('Staf <= 0.05\nI1 <= 5');
    await expect(absoluteErrors(page)).toHaveText(['Line 1: There is no column called Staf.']);
    await expectStopped(page, `${ONE_UNUSABLE}Absolute <Staf <= 0.05>: There is no column called Staf.`);
  }
  expect(valueIn(await saveFromParametersTab(page))).toBe('Staf <= 0.05; I1 <= 5');
});

/** Saves from the Parameters tab, where the button is. */
async function saveFromParametersTab(page: Page): Promise<string> {
  await page.locator('#tab-params').click();
  const saved = await saveParameters(page);
  await page.locator('#tab-weights').click();
  return saved;
}

const WITH_2020 = 'DMU,I1,I2,2020,O1\nA,2,5,1,1\nB,4,2,1,3\nC,3,3,1,2\nD,6,1,1,4\n';
/** No DMU can have a weight of 2020 or more, so a run without valid scores used the restriction. */
async function expectNoScores(page: Page): Promise<void> {
  const scores = await scoresOf(page);
  expect(Object.keys(scores)).toEqual(['A', 'B', 'C', 'D']);
  for (const score of Object.values(scores)) expect(score).not.toMatch(/^\d/);
}

for (const validated of [false, true]) {
  test(`a line whose bound is the name of a column follows its own column, ${validated ? '' : 'not '}validated`, async ({ page }) => {
    await openWithChoices(page, WITH_2020, 'I1;I2;2020');
    await absoluteBox(page).fill('I1 >= 2020');
    if (validated) {
      await validate(page);
      await expect(absoluteErrors(page)).toHaveCount(0);
    }
    await heading(page, 1).fill('X');
    await expect(absoluteBox(page)).toHaveValue('I1 >= 2020');
    await heading(page, 0).fill('Staff');
    await expect(absoluteBox(page)).toHaveValue('Staff >= 2020');
    await heading(page, 2).fill('Year');
    await expect(absoluteBox(page)).toHaveValue('Staff >= 2020');
    await expectNoScores(page);
  });
}

test('a loaded line whose bound is the name of a column shows, is not marked, and is used', async ({ page }) => {
  await openWithChoices(page, WITH_2020, 'I1;I2;2020', 'O1', '<ABS_WEIGHT_RESTRICTIONS> {I1 >= 2020}\n');
  await expect(page.locator('#messages .message')).toHaveCount(0);
  await expect(absoluteBox(page)).toHaveValue('I1 >= 2020');
  await expect(absoluteErrors(page)).toHaveCount(0);
  await expectNoScores(page);
});

for (const line of ['Staf >= 2', '2 <= Staf']) {
  test(`a bound does not follow a column of that name if the other side is unknown: ${line}`, async ({ page }) => {
    await openWithChoices(page, 'DMU,I1,2,I3,O1\nA,2,5,1,1\nB,4,2,1,3\n', 'I1;2');
    await absoluteBox(page).fill(line);
    await validate(page);
    await heading(page, 1).fill('X');
    await expect(absoluteBox(page)).toHaveValue(line);
    await expectStopped(page, `${ONE_UNUSABLE}Absolute <${line}>: There is no column called Staf.`);
  });
}

for (const number of ['0.1', '0.2']) {
  test(`a restriction on a name that a chosen column takes is left out, also with a column headed ${number}`, async ({ page }) => {
    await openWithChoices(page, `DMU,Old,I2,${number},O1\nA,2,5,3,1\nB,4,2,4,3\nC,3,3,2,2\nD,6,1,5,4\n`, 'I2');
    // no column is called I1
    await absoluteBox(page).fill('I1 <= 0.1');
    await validate(page);
    await expect(absoluteErrors(page)).toHaveText(['Line 1: There is no column called I1.']);
    await heading(page, 1).fill('I1');
    await expect(page.locator('#messages .message')).toHaveText([/The weight restriction <I1 <= 0\.1> was left out, because column C is now called I1\./]);
    await expect(absoluteBox(page)).toHaveValue('');
    await expect(page.locator('#weights-warning')).toBeEmpty();
    expect(await scoresOf(page)).toEqual({ A: '0.050000', B: '0.375000', C: '0.166667', D: '1.000000' });
    await expect(page.locator('#tab-weights')).toHaveText('Weights editor');
  });
}

test('a restriction on a column that is not chosen is left out when a chosen column takes its old name', async ({ page }) => {
  await openWithChoices(page, 'DMU,I1,I2,0.1,O1\nA,2,5,3,1\nB,4,2,4,3\nC,3,3,2,2\nD,6,1,5,4\n');
  await absoluteBox(page).fill('I1 <= 0.1');
  await validate(page);
  await roleList(page, 'I1').selectOption('Not used');
  await heading(page, 0).fill('Old');
  await heading(page, 1).fill('I1');
  await expect(page.locator('#messages .message')).toHaveText([/The weight restriction <I1 <= 0\.1> was left out, because column C is now called I1\./]);
  await expect(absoluteBox(page)).toHaveValue('');
  expect(await scoresOf(page)).toEqual({ A: '0.050000', B: '0.375000', C: '0.166667', D: '1.000000' });
});

// I1 alone gives A 0.281250, B 0.750000, C 0.642857 and D 1.000000
const THREE_INPUTS = 'DMU,I1,X,Y,O1\nA,8,1,3,1\nB,9,2,1,3\nC,7,2,2,2\nD,9,1,4,4\n';

for (const order of [[1, 2], [2, 1]]) {
  test(`restrictions on two columns that are not chosen stay as typed when the headings are swapped, column ${order[0]} first`, async ({ page }) => {
    await openWithChoices(page, THREE_INPUTS, 'I1');
    await absoluteBox(page).fill('X <= 0.1\nY <= 0.2');
    await ratioBox(page).fill('Y/X >= 3');
    for (const column of order) await heading(page, column).fill(column === 1 ? 'Y' : 'X');
    for (const name of ['X', 'Y']) await roleList(page, name).selectOption('Input');
    await expect(absoluteBox(page)).toHaveValue('X <= 0.1\nY <= 0.2');
    await expect(ratioBox(page)).toHaveValue('Y/X >= 3');
    // pyDEA's scores for the data with these headings and restrictions
    expect(await scoresOf(page)).toEqual({ A: '0.285417', B: '0.750000', C: '0.642857', D: '1.000000' });
    await expect(absoluteBox(page)).toHaveValue('X <= 0.1\nY <= 0.2');
    await expect(ratioBox(page)).toHaveValue('Y/X >= 3');
  });
}

test('a loaded restriction on an unknown name is not taken by a column whose heading passes through that name', async ({ page }) => {
  await openWithChoices(page, THREE_INPUTS, 'I1', 'O1', '<ABS_WEIGHT_RESTRICTIONS> {Sta <= 0.01}\n');
  await heading(page, 2).fill('');
  await heading(page, 2).pressSequentially('Staff');
  await roleList(page, 'Staff').selectOption('Input');
  await expect(absoluteBox(page)).toHaveValue('Sta <= 0.01');
  await expectStopped(page, `${ONE_UNUSABLE}Absolute <Sta <= 0.01>: There is no column called Sta.`);
  await absoluteBox(page).fill('Staff <= 0.01');
  expect(await scoresOf(page)).toEqual({ A: '0.282813', B: '0.772500', C: '0.650000', D: '1.000000' });
});

for (const use of ['Input', 'Output']) {
  test(`a mark goes when the column of its line is chosen as an ${use.toLowerCase()}`, async ({ page }) => {
    await openWithChoices(page, ISSUE_DATA, 'I1');
    await absoluteBox(page).fill('I2 <= 5');
    await validate(page);
    await expect(absoluteErrors(page)).toHaveText(['Line 1: I2 is not chosen as an input or output.']);
    await expect(page.locator('#weights-warning')).not.toBeEmpty();
    // still not an input or output
    await roleList(page, 'I2').selectOption('Categorical');
    await expect(absoluteErrors(page)).toHaveCount(1);
    await roleList(page, 'I2').selectOption(use);
    await expect(absoluteErrors(page)).toHaveCount(0);
    await expect(page.locator('#weights-warning')).toBeEmpty();
    await expect(absoluteBox(page)).toHaveValue('I2 <= 5');
  });
}

test('only marked lines are checked again when a choice changes', async ({ page }) => {
  await openWithChoices(page, ISSUE_DATA, 'I1');
  await absoluteBox(page).fill('Staf <= 1\nI2 <= 5\nI1 <= 5');
  await validate(page);
  await absoluteBox(page).fill('Staf <= 1\nI2 <= 5\nI1 <= 5\nnonsense');
  await roleList(page, 'I2').selectOption('Input');
  await expect(absoluteErrors(page)).toHaveText(['Line 1: There is no column called Staf.']);
  // I1 <= 5 can no longer be used, but has no mark
  await roleList(page, 'I1').selectOption('Not used');
  await expect(absoluteErrors(page)).toHaveText(['Line 1: There is no column called Staf.']);
  await expect(absoluteBox(page)).toHaveValue('Staf <= 1\nI2 <= 5\nI1 <= 5\nnonsense');
  // without an input, no line is marked because its column is not chosen
  await absoluteBox(page).fill('I1 <= 5');
  await validate(page);
  await expect(absoluteErrors(page)).toHaveCount(1);
  await roleList(page, 'I2').selectOption('Not used');
  await expect(absoluteErrors(page)).toHaveCount(0);
});

test('a heading that is emptied and typed again marks no line that was not checked', async ({ page }) => {
  await openWithChoices(page, ISSUE_DATA, 'I1');
  await absoluteBox(page).fill('I1 <= 5');
  await validate(page);
  await absoluteBox(page).fill('I1 <= 5\nStaf');
  await heading(page, 1).fill('');
  await heading(page, 1).fill('Staff');
  await expect(absoluteErrors(page)).toHaveCount(0);
});

test('the reason of a mark follows a removed column', async ({ page }) => {
  await openWithChoices(page, ISSUE_DATA, 'I1');
  await absoluteBox(page).fill('I2 <= 5');
  await validate(page);
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  await page.locator('#modify-table summary').click();
  await page.locator('input[data-kind="select-column"][data-column="1"]').check();
  await page.locator('#remove-columns').click();
  await expect(absoluteErrors(page)).toHaveText(['Line 1: There is no column called I2.']);
});

test('a rename changes only the names in the typed lines', async ({ page }) => {
  await openWithChoices(page);
  await absoluteBox(page).fill('  I2<=5\n\n0.1  >=  I1 ;I1 <= many;; I2 >= 0.1\nnot a I1 restriction\n\nI1 <= 9.50');
  await ratioBox(page).fill('\n I1/I2 >= 2\n5 >= I2/I1');
  await heading(page, 0).fill('S');
  await heading(page, 0).fill('Staff');
  await expect(absoluteBox(page)).toHaveValue('  I2<=5\n\n0.1  >=  Staff ;Staff <= many;; I2 >= 0.1\nnot a I1 restriction\n\nStaff <= 9.50');
  await expect(ratioBox(page)).toHaveValue('\n Staff/I2 >= 2\n5 >= I2/Staff');
  await expect(absoluteErrors(page)).toHaveText([/^Line 3: .*not <many>$/, /^Line 4: Unexpected constraint type/]);
  expect(valueIn(await saveFromParametersTab(page))).toBe('I2<=5; 0.1  >=  Staff; Staff <= many; I2 >= 0.1; not a I1 restriction; Staff <= 9.50');
});

test('a line deleted in the editor is gone', async ({ page }) => {
  await openWithChoices(page, ISSUE_DATA, 'I1;I2', 'O1', '<ABS_WEIGHT_RESTRICTIONS> {I1 <= 5; I2 <= 7; Staf <= 1}\n');
  await absoluteBox(page).fill('I2 <= 7');
  await expect(absoluteErrors(page)).toHaveCount(0);
  await heading(page, 0).fill('Staff');
  await expect(absoluteBox(page)).toHaveValue('I2 <= 7');
  expect(valueIn(await saveFromParametersTab(page))).toBe('I2 <= 7');
  await absoluteBox(page).fill('');
  await heading(page, 0).fill('I1');
  await expect(absoluteBox(page)).toHaveValue('');
  expect(valueIn(await saveFromParametersTab(page))).toBe('');
  await runAndWait(page);
});

test('marks stay with their lines when lines are added, deleted and renamed', async ({ page }) => {
  await openWithChoices(page);
  const box = absoluteBox(page);
  await box.fill('Staf <= 1\nI1 <= 5');
  await validate(page);
  await expect(absoluteErrors(page)).toHaveText(['Line 1: There is no column called Staf.']);
  await box.press('Control+Home');
  await box.pressSequentially('I2 <= 5\n');
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('I2 <= 5\nStaf <= 1\nI1 <= 5');
  await expect(absoluteErrors(page)).toHaveText(['Line 2: There is no column called Staf.']);
  await heading(page, 0).fill('A long name');
  await expect(box).toHaveValue('I2 <= 5\nStaf <= 1\nA long name <= 5');
  await expect(absoluteErrors(page)).toHaveText(['Line 2: There is no column called Staf.']);
  await box.fill('I2 <= 5\nA long name <= 5');
  await expect(absoluteErrors(page)).toHaveCount(0);
  await expect(box).toHaveAttribute('aria-invalid', 'false');
  await expect(page.locator('#weights-warning')).toBeEmpty();
});

test('typed lines are renamed and saved in order, and saving names and marks those that cannot be used', async ({ page }) => {
  await openWithChoices(page);
  await absoluteBox(page).fill('I2 <= 5\nnot a restriction\nI1 >= 0.1');
  await heading(page, 0).fill('Staff');
  for (let i = 0; i < 2; i++) {
    expect(valueIn(await saveFromParametersTab(page))).toBe('I2 <= 5; not a restriction; Staff >= 0.1');
    await expect(absoluteBox(page)).toHaveValue('I2 <= 5\nnot a restriction\nStaff >= 0.1');
    // one warning, also after saving again
    await expect(page.locator('#messages .message > div > div')).toHaveText([cannotBeUsed('not a restriction', 'Unexpected constraint type, supported types >= and <=.')]);
  }
  await absoluteBox(page).fill('I2 <= 5\nStaf >= 0.1');
  expect(valueIn(await saveFromParametersTab(page))).toBe('I2 <= 5; Staf >= 0.1');
  await expect(page.locator('#messages .message > div > div')).toHaveText([cannotBeUsed('Staf >= 0.1', 'There is no column called Staf.')]);
  await expect(absoluteErrors(page)).toHaveText(['Line 2: There is no column called Staf.']);
  await absoluteBox(page).fill('I2 <= 5');
  await saveFromParametersTab(page);
  await expect(page.locator('#messages .message')).toHaveCount(0);
});

for (const value of ['Beds <= 1; I1 <= 5', 'nonsense;;I1<=5 ;I1<=5;  Beds  >= 1;', 'a{b}; <x> {y}; I1 <= 5}', 'I1 <= 5\x0cI2 <= 5; bad', 'I1/I2 >= 1; 0.1 <= I1 <= 5; >= ; 5 >=', 'I1 <= 5\u2028; Staf <= 1']) {
  test(`loading and saving parameters keeps the restrictions as they are: ${JSON.stringify(value)}`, async ({ page }) => {
    const kinds = ['ABS_WEIGHT_RESTRICTIONS', 'VIRTUAL_WEIGHT_RESTRICTIONS', 'PRICE_RATIO_RESTRICTIONS'];
    let file = `<DATA_FILE> {data.csv}\n<INPUT_CATEGORIES> {I1;I2}\n<OUTPUT_CATEGORIES> {O1}\n${MULTIPLIER}${kinds.map((kind) => `<${kind}> {${value}}\n`).join('')}`;
    await open(page);
    for (let i = 0; i < 2; i++) {
      await page.locator('#params-file').setInputFiles([{ name: `p${i}.txt`, mimeType: 'text/plain', buffer: Buffer.from(file) }, csvFile(ISSUE_DATA)]);
      await expect(page.locator('#status')).toHaveText(`Loaded parameters from p${i}.txt.`);
      file = await saveParameters(page);
      const lines = file.split(/\r?\n/);
      for (const kind of kinds) expect(lines).toContain(`<${kind}> {${value}}`);
    }
  });
}

test('names with # are saved in the parameters file without a warning, and it loads again in full', async ({ page }) => {
  const data = 'DMU,# Doctors,O#1,a#b\nA,2,1,1\nB,4,3,2\n';
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile(data));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  await page.getByRole('combobox', { name: 'Use # Doctors as' }).selectOption('Input');
  await page.getByRole('combobox', { name: 'Use O#1 as' }).selectOption('Output');
  await page.getByRole('combobox', { name: 'Use a#b as' }).selectOption('Categorical');
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  await page.getByLabel('Enter absolute weight restrictions:').fill('# Doctors <= 5');
  await page.getByRole('tab', { name: 'Parameters', exact: true }).first().click();
  const saved = await saveParameters(page);
  expect(saved).toContain('<INPUT_CATEGORIES> {# Doctors}');
  await expect(page.locator('#messages .message')).toHaveCount(0);

  await loadBoth(page, saved, data);
  await expect(page.locator('#messages .message')).toHaveCount(0);
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['# Doctors']);
  await expect(page.locator('#output-categories th[scope="row"]')).toHaveText(['O#1']);
  await expect(page.locator('#categorical')).toHaveText('a#b');
  await expect(page.getByLabel('Enter absolute weight restrictions:')).toHaveValue('# Doctors <= 5');
  await runAndWait(page);
});

test('a weight restriction with a note after # is saved and loaded with every line', async ({ page }) => {
  const data = 'DMU,I1,I2,O1\nA,2,1,3\nB,4,2,1\n';
  const lines = 'I1 <= 5\nI2 <= 7 # note';
  await loadBoth(page, '<INPUT_CATEGORIES> {I1;I2}\n<OUTPUT_CATEGORIES> {O1}\n', data);
  await page.getByRole('tab', { name: 'Weights editor' }).click();
  const box = page.getByLabel('Enter absolute weight restrictions:');
  await box.fill(lines);
  await page.getByRole('tab', { name: 'Parameters', exact: true }).first().click();
  const saved = await saveParameters(page);
  expect(saved).toContain('<ABS_WEIGHT_RESTRICTIONS> {I1 <= 5; I2 <= 7 # note}\n');
  await loadBoth(page, saved, data);
  await expect(box).toHaveValue(lines);
  await expect(page.locator('#messages')).toContainText("The weight restriction <I2 <= 7 # note> can't be used:");
  expect(await saveParameters(page)).toBe(saved);
});

test('saving parameters warns about a name the file can\'t hold', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,Doctors}#1,O1\nA,2,1\nB,4,3\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  await page.getByRole('combobox', { name: 'Use Doctors}#1 as' }).selectOption('Input');
  const warning = page.getByRole('alert').filter({
    hasText: "can't be loaded again in full: <INPUT_CATEGORIES> contains a line break, or a # after a }, which the file format can't hold.",
  });
  await saveParameters(page);
  await expect(warning).toBeVisible();
  await warning.getByRole('button').click();
  await page.locator('input[data-kind="header"][data-column="0"]').fill('Doctors#1');
  await saveParameters(page);
  await expect(warning).toHaveCount(0);
});

test('an .xls file can be chosen, and the page says what to do with it', async ({ page }) => {
  await chooseTwoInputs(page);
  await expect(page.locator('#data-file')).toHaveAttribute('accept', '.xlsx,.csv,.xls');
  const old = (name: string) => ({ name, mimeType: 'application/vnd.ms-excel', buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0]) });
  const messages = page.locator('#messages .message');
  for (const name of ['wards.xls', 'WARDS.XLS']) {
    await page.locator('#data-file').setInputFiles(old(name));
    await expect(messages).toHaveText(["Error: webDEA can't read .xls files. Open it in Excel, save it as .xlsx, then load that file.×"]);
    await expect(page.locator('#status')).toHaveText('Ready.');
    await expect(page.locator('#data-file-name')).toHaveText('File: data.csv');
    await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['I1', 'I2']);
    await messages.getByRole('button').click();
  }
  // also with its parameters file, which is then not loaded, also if that has no extension
  await expect(page.locator('#params-file')).toHaveAttribute('accept', '.txt,.xlsx,.csv,.xls,text/plain');
  for (const name of ['params.txt', 'params']) {
    await page.locator('#params-file').setInputFiles([old('wards.xls'), { ...paramsFile('<DATA_FILE> {wards.xls}\n'), name }]);
    await expect(messages).toHaveText(["Error: webDEA can't read .xls files. Open it in Excel, save it as .xlsx, then load that file.×"]);
    await messages.getByRole('button').click();
  }
  await expect(page.locator('#params-file-name')).toHaveText('Parameters loaded from file: none');
});

test('an xlsx file with several sheets asks which sheet to read', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(pydeaData('DEA_example_data.xlsx'));
  const dialog = page.getByRole('dialog', { name: 'Choose a sheet' });
  await expect(dialog).toBeVisible();
  const options = await dialog.locator('option').allTextContents();
  expect(options.length).toBeGreaterThan(1);
  await dialog.getByLabel('Choose sheet name where data is stored:').selectOption(options[0]!);
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(page.locator('#status')).toHaveText(new RegExp(`^Loaded DEA_example_data\\.xlsx, sheet ${options[0]}`));
});

test('both csv styles neutralise formulas and quote text', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1\n"=HYPERLINK(""http://example.invalid"",""x"")",2,3\n"B, Ltd",4,1\n@SUM,1,1\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv: 3 DMUs/);
  await page.getByRole('combobox', { name: 'Use I1 as' }).selectOption('Input');
  await page.getByRole('combobox', { name: 'Use O1 as' }).selectOption('Output');
  await runAndWait(page);
  await page.locator('input[name="solution-format"][value="csv"]').check();
  const save = async (style: string) => {
    await page.locator('#csv-style').selectOption(style);
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save solution' }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('data_result.zip');
    return strFromU8(unzipSync(await bytesOf(download))['data_result/EfficiencyScores.csv']!);
  };
  const safe = await save('safe');
  expect(safe).toContain('\n"\'=HYPERLINK(""http://example.invalid"",""x"")",');
  expect(safe).toContain('\n"B, Ltd",');
  expect(safe).toContain("\n'@SUM,");
  expect(safe).toContain('\n"input orientation, VRS"');
  // pyDEA b3d7870 quotes and guards text too
  const pydea = await save('pydea');
  expect(pydea).toContain('\n"\'=HYPERLINK(""http://example.invalid"",""x"")",');
  expect(pydea).toContain('\n"B, Ltd",');
  expect(pydea).toContain("\n'@SUM,");
  expect(pydea).toContain('\n"input orientation, VRS"');
});

test('the Solution tab shows names as they are', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1\n"Smith, John",2,1\n-North,4,3\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  await page.getByRole('combobox', { name: 'Use I1 as' }).selectOption('Input');
  await page.getByRole('combobox', { name: 'Use O1 as' }).selectOption('Output');
  await runAndWait(page);
  await page.getByRole('tab', { name: 'Efficiency', exact: true }).click();
  const solution = page.locator('#solution-view');
  await expect(solution.getByRole('rowheader', { name: 'Smith, John', exact: true })).toHaveCount(1);
  await expect(solution.getByRole('rowheader', { name: '-North', exact: true })).toHaveCount(1);
});

/**
 * Loads Book1 and starts a run of four models, so that what is asked of the worker next waits for a while.
 * In the multiplier form, because the envelopment form can end before a test has looked at the page.
 */
async function startLongRun(page: Page): Promise<void> {
  await chooseExample(page, 'book1');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Book1/);
  for (const value of ['CRS', 'NIRS', 'NDRS']) await page.locator(`input[name="rts"][value="${value}"]`).check();
  await openAdvanced(page);
  await page.locator('input[name="form"][value="multi"]').check();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
}

const OTHER = { name: 'other.csv', mimeType: 'text/csv', buffer: Buffer.from('DMU,X,Y\nQ,1,2\n') };

for (const [what, id, files] of [
  ['data file', '#data-file', [OTHER]],
  ['parameters file with its data', '#params-file', [{ name: 'p.txt', mimeType: 'text/plain', buffer: Buffer.from('<DATA_FILE> {other.csv}\n<INPUT_CATEGORIES> {X}\n<OUTPUT_CATEGORIES> {Y}\n<ORIENTATION> {output}\n') }, OTHER]],
] as const) {
  test(`a ${what} that waited for a run asks before it replaces edits made meanwhile`, async ({ page }) => {
    test.setTimeout(240_000);
    const asked: string[] = [];
    let answer = false;
    page.on('dialog', (dialog) => {
      asked.push(dialog.message());
      void (answer ? dialog.accept() : dialog.dismiss());
    });
    const cellInput = page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]');
    const header = page.locator('input[data-kind="header"][data-column="0"]');
    const name = page.locator('#data-file-name');
    for (answer of [false, true]) {
      await open(page);
      asked.length = 0;
      await startLongRun(page);
      const category = await header.inputValue();
      await expect(page.locator('#input-categories th[scope="row"]').first()).toHaveText(category);
      await page.locator(id).setInputFiles([...files]);
      await expect(page.locator('#status')).not.toHaveText(/^Loaded/);
      await cellInput.fill('12345');
      await header.fill('Edited');
      // the edits were made while the run went on, before the file was read
      await expect(page.locator('#cancel')).toBeEnabled();
      expect(asked).toEqual([]);
      await expect.poll(() => asked.length, { timeout: 90_000 }).toBe(1);
      expect(asked).toEqual(['The data has changes that are not saved. Discard them?']);
      if (answer) {
        await expect(name).toHaveText('File: other.csv');
        await expect(header).toHaveValue('X');
      } else {
        await expect(name).toHaveText('File: book1.csv*');
        await expect(header).toHaveValue('Edited');
        await expect(cellInput).toHaveValue('12345');
        await expect(page.locator('#input-categories th[scope="row"]').first()).toHaveText('Edited');
        await expect(page.locator('input[name="orientation"][value="input"]')).toBeChecked();
        await expect(page.locator('#params-file-name')).not.toContainText('p.txt');
        await expect(page.locator('#status')).not.toHaveText(/^Reading/);
      }
      expect(asked).toHaveLength(1);
    }
  });
}

test('a file that waited for a run is loaded without a second question when nothing was edited meanwhile', async ({ page }) => {
  test.setTimeout(240_000);
  const asked: string[] = [];
  page.on('dialog', (dialog) => {
    asked.push(dialog.message());
    void dialog.accept();
  });
  await open(page);
  await startLongRun(page);
  await page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]').fill('12345');
  // the one question is about the edit made before the file was chosen
  await page.locator('#data-file').setInputFiles([OTHER]);
  await expect.poll(() => asked.length).toBe(1);
  await expect(page.locator('#data-file-name')).toHaveText('File: book1.csv*');
  await expect(page.locator('#data-file-name')).toHaveText('File: other.csv', { timeout: 90_000 });
  expect(asked).toHaveLength(1);
});

test('an example that is slow to arrive asks before it replaces edits made meanwhile', async ({ page }) => {
  const asked: string[] = [];
  let answer = false;
  page.on('dialog', (dialog) => {
    asked.push(dialog.message());
    void (answer ? dialog.accept() : dialog.dismiss());
  });
  const cellInput = page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]');
  let arrive = () => {};
  await page.route('**/samples/book1.json', async (route) => {
    await new Promise<void>((resolve) => (arrive = resolve));
    await route.continue();
  });
  await open(page);
  for (answer of [false, true]) {
    asked.length = 0;
    await page.locator('#data-file').setInputFiles([OTHER]);
    await expect(page.locator('#status')).toHaveText(/^Loaded other\.csv/);
    const requested = page.waitForRequest('**/samples/book1.json');
    await chooseExample(page, 'book1');
    await requested;
    await cellInput.fill('7');
    expect(asked).toEqual([]);
    arrive();
    await expect.poll(() => asked.length).toBe(1);
    await expect(page.locator('#data-file-name')).toHaveText(answer ? 'File: book1.csv' : 'File: other.csv*');
    if (!answer) {
      await expect(cellInput).toHaveValue('7');
      await cellInput.fill('8');
      // saved, so that the next file is not asked about
      await page.getByRole('button', { name: 'Save data', exact: true }).click();
      await expect(page.locator('#data-file-name')).toHaveText('File: other.csv');
    }
  }
});

test.describe('only the file that was chosen last is loaded', () => {
  const file = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
  const TITLED = file('titled.csv', 'Survey 2019,,\nDMU,V,W\nT,1,2\nU,2,3\n');
  const TITLED_TOO = file('titled2.csv', 'Notes on beds,,\nDMU,Beds,Staff\nR,5,6\nS,7,8\n');
  const parametersFor = (name: string) => ({ name: 'p.txt', mimeType: 'text/plain', buffer: Buffer.from(`<DATA_FILE> {${name}}\n<INPUT_CATEGORIES> {V}\n<OUTPUT_CATEGORIES> {W}\n<ORIENTATION> {output}\n`) });
  const fileName = (page: Page) => page.locator('#data-file-name');
  const headings = (page: Page) => page.locator('input[data-kind="header"]');
  const openDialogs = (page: Page) => page.locator('dialog[open]');
  const workbook = async (name: string, sheets: string[]) => ({
    name,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(
      await writeXlsxFile(
        sheets.map((sheet) => ({ sheet, data: [[{ value: 'DMU' }, { value: `${sheet}1` }, { value: `${sheet}2` }], [{ value: 'A' }, { value: 1 }, { value: 2 }]] })),
      ).toArrayBuffer(),
    ),
  });
  /** Waits until everything asked of the worker so far has been answered. */
  const settle = async (page: Page) => {
    await page.waitForTimeout(500);
    await expect(openDialogs(page)).toHaveCount(0);
  };

  test('after a run, the file chosen first asks nothing and does not replace the second', async ({ page }) => {
    test.setTimeout(240_000);
    await open(page);
    await startLongRun(page);
    await page.locator('#data-file').setInputFiles([TITLED]);
    await page.locator('#data-file').setInputFiles([OTHER]);
    await expect(page.locator('#cancel')).toBeEnabled();
    await expect(fileName(page)).toHaveText('File: other.csv', { timeout: 90_000 });
    await settle(page);
    await expect(fileName(page)).toHaveText('File: other.csv');
    await expect(headings(page).nth(0)).toHaveValue('X');
    await expect(page.locator('#status')).toHaveText(/^Loaded other\.csv/);
    await expect(page.locator('#messages .message')).toHaveCount(0);
  });

  test('an open question about a title closes, and its answer is not used for the next file', async ({ page }) => {
    await open(page);
    await page.locator('#data-file').setInputFiles([TITLED]);
    await expect(page.locator('#title-question')).toContainText('Survey 2019');
    await page.locator('#data-file').setInputFiles([TITLED_TOO]);
    await expect(page.locator('#title-question')).toContainText('Notes on beds');
    await expect(openDialogs(page)).toHaveCount(1);
    await page.locator('#title-dialog').getByRole('button', { name: 'Yes' }).click();
    await expect(fileName(page)).toHaveText('File: titled2.csv');
    await settle(page);
    await expect(fileName(page)).toHaveText('File: titled2.csv');
    await expect(headings(page).nth(0)).toHaveValue('Beds');
    await expect(page.locator('#messages .message')).toHaveCount(1);

    // to a file that asks nothing
    await page.locator('#data-file').setInputFiles([TITLED]);
    await expect(openDialogs(page)).toHaveCount(1);
    await page.locator('#data-file').setInputFiles([OTHER]);
    await expect(fileName(page)).toHaveText('File: other.csv');
    await settle(page);
    await expect(headings(page).nth(0)).toHaveValue('X');
  });

  test('the same for the sheet and the decimal mark', async ({ page }) => {
    await open(page);
    await page.locator('#data-file').setInputFiles([await workbook('one.xlsx', ['A', 'B'])]);
    await expect(page.locator('#sheet-select option')).toHaveText(['A', 'B']);
    await page.locator('#data-file').setInputFiles([await workbook('two.xlsx', ['P', 'Q'])]);
    await expect(page.locator('#sheet-select option')).toHaveText(['P', 'Q']);
    await page.locator('#sheet-select').selectOption('Q');
    await page.locator('#sheet-dialog').getByRole('button', { name: 'OK' }).click();
    await expect(fileName(page)).toHaveText('File: two.xlsx');
    await settle(page);
    await expect(headings(page).nth(0)).toHaveValue('Q1');
    await expect(page.locator('#messages .message')).toHaveCount(0);

    await page.locator('#params-file').setInputFiles([parametersFor('d1.csv'), file('d1.csv', 'DMU;D;E\nA;1.234;2\nB;2.345;3\n')]);
    await expect(page.locator('#decimal-question')).toContainText('1.234');
    await page.locator('#data-file').setInputFiles([file('d2.csv', 'DMU;F;G\nA;5,678;2\nB;6,789;3\n')]);
    await expect(page.locator('#decimal-question')).toContainText('5,678');
    await page.locator('#decimal-comma').click();
    await expect(fileName(page)).toHaveText('File: d2.csv');
    await settle(page);
    await expect(headings(page).nth(0)).toHaveValue('F');
    await expect(page.locator('#params-file-name')).not.toContainText('p.txt');
    await expect(page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]')).toHaveValue('5.678');
  });

  test('a parameters file with data and an example stop an earlier file, and are stopped by a later one', async ({ page }) => {
    await open(page);
    // the whole parameters file stops with its data
    await page.locator('#params-file').setInputFiles([parametersFor('titled.csv'), TITLED]);
    await expect(openDialogs(page)).toHaveCount(1);
    await page.locator('#data-file').setInputFiles([OTHER]);
    await expect(fileName(page)).toHaveText('File: other.csv');
    await settle(page);
    await expect(page.locator('input[name="orientation"][value="input"]')).toBeChecked();
    await expect(page.locator('#params-file-name')).not.toContainText('p.txt');
    await expect(headings(page).nth(0)).toHaveValue('X');

    await page.locator('#data-file').setInputFiles([TITLED_TOO]);
    await expect(openDialogs(page)).toHaveCount(1);
    await page.locator('#params-file').setInputFiles([parametersFor('titled.csv'), TITLED]);
    await expect(page.locator('#title-question')).toContainText('Survey 2019');
    await page.locator('#title-dialog').getByRole('button', { name: 'Yes' }).click();
    await expect(page.locator('#status')).toHaveText('Loaded parameters from p.txt.');
    await settle(page);
    await expect(fileName(page)).toHaveText('File: titled.csv');
    await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['V']);

    // a parameters file for the data that is loaded
    await page.locator('#data-file').setInputFiles([TITLED_TOO]);
    await expect(openDialogs(page)).toHaveCount(1);
    await page.locator('#params-file').setInputFiles([parametersFor('titled.csv')]);
    await page.locator('#title-dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('#status')).toHaveText('Loaded parameters from p.txt.');
    await settle(page);
    await expect(fileName(page)).toHaveText('File: titled.csv');

    await page.locator('#data-file').setInputFiles([TITLED_TOO]);
    await expect(openDialogs(page)).toHaveCount(1);
    await chooseExample(page, 'book1', 'script');
    await expect(page.locator('#status')).toHaveText(/^Loaded the example Book1/);
    await settle(page);
    await expect(fileName(page)).toHaveText('File: book1.csv');

    // an example that arrives after a file was chosen
    let arrive = () => {};
    await page.route('**/samples/book1.json', async (route) => {
      await new Promise<void>((resolve) => (arrive = resolve));
      await route.continue();
    });
    const requested = page.waitForRequest('**/samples/book1.json');
    await chooseExample(page, 'book1');
    await requested;
    await page.locator('#data-file').setInputFiles([OTHER]);
    await expect(fileName(page)).toHaveText('File: other.csv');
    const arrived = page.waitForResponse('**/samples/book1.json');
    arrive();
    await arrived;
    await settle(page);
    await expect(fileName(page)).toHaveText('File: other.csv');
    await expect(page.locator('#status')).toHaveText(/^Loaded other\.csv/);
  });

  test.describe('a parameters file chosen alone waits for the data that is still loading', () => {
    const parameters = (name: string, data: string, input: string, output: string, orientation: string) => ({
      name,
      mimeType: 'text/plain',
      buffer: Buffer.from(`<DATA_FILE> {${data}}\n<INPUT_CATEGORIES> {${input}}\n<OUTPUT_CATEGORIES> {${output}}\n<DEA_FORM> {env}\n<RETURN_TO_SCALE> {CRS}\n<ORIENTATION> {${orientation}}\n<MULTIPLIER_MODEL_TOLERANCE> {0}\n`),
    });
    const inputs = (page: Page) => page.locator('#input-categories th[scope="row"]');
    const orientation = (page: Page, value: string) => page.locator(`input[name="orientation"][value="${value}"]`);
    const messages = (page: Page) => page.locator('#messages .message');
    const yes = (page: Page) => page.locator('#title-dialog').getByRole('button', { name: 'Yes' }).click();
    const notLoaded = 'The parameters file p.txt was not loaded, because other data was chosen after it. To use it, load it again.';

    for (const name of ['book1.csv', 'other.csv']) {
      test(`after a run, it is used with the new ${name}`, async ({ page }) => {
        test.setTimeout(240_000);
        await open(page);
        await startLongRun(page);
        await page.locator('#data-file').setInputFiles([file(name, 'DMU,X,Y\nA,2,2\nB,4,1\n')]);
        await page.locator('#params-file').setInputFiles([parameters('p.txt', name, 'X', 'Y', 'input')]);
        await expect(page.locator('#cancel')).toBeEnabled();
        await expect(page.locator('#status')).toHaveText('Loaded parameters from p.txt.', { timeout: 90_000 });
        await expect(fileName(page)).toHaveText(`File: ${name}`);
        await expect(headings(page).nth(0)).toHaveValue('X');
        await expect(inputs(page)).toHaveText(['X']);
        await expect(messages(page)).toHaveCount(0);
        await runAndWait(page);
        await expect(scoreOfB(page)).toHaveText('0.250000');
      });
    }

    test('if the data cannot be read, it is used with the data that is there', async ({ page }) => {
      test.setTimeout(240_000);
      await open(page);
      await startLongRun(page);
      const [input, output] = [await headings(page).nth(0).inputValue(), await headings(page).nth(1).inputValue()];
      await page.locator('#data-file').setInputFiles([file('broken.xlsx', 'no workbook')]);
      await page.locator('#params-file').setInputFiles([parameters('p.txt', 'book1.csv', input, output, 'output')]);
      await expect(page.locator('#cancel')).toBeEnabled();
      await expect(page.locator('#status')).toHaveText('Loaded parameters from p.txt.', { timeout: 90_000 });
      await expect(fileName(page)).toHaveText('File: book1.csv');
      await expect(inputs(page)).toHaveText([input]);
      await expect(orientation(page, 'output')).toBeChecked();
      await expect(messages(page).filter({ hasText: 'The file cannot be read as an xlsx workbook' })).toHaveCount(1);
    });

    test('Cancel in the title question: it is used with the data that is there, or without data', async ({ page }) => {
      await open(page);
      await page.locator('#data-file').setInputFiles([OTHER]);
      await expect(fileName(page)).toHaveText('File: other.csv');
      for (const [data, warnings] of [['other.csv', 0], ['titled.csv', 1]] as const) {
        await orientation(page, 'input').check({ force: true });
        await page.locator('#data-file').setInputFiles([TITLED]);
        await expect(openDialogs(page)).toHaveCount(1);
        await page.locator('#params-file').setInputFiles([parameters('p.txt', data, 'X', 'Y', 'output')]);
        await page.waitForTimeout(300);
        await expect(openDialogs(page)).toHaveCount(1);
        await expect(orientation(page, 'input')).toBeChecked();
        await expect(page.locator('#status')).toHaveText('Waiting for the data before loading p.txt…');
        await page.locator('#title-dialog').getByRole('button', { name: 'Cancel' }).click();
        await expect(page.locator('#status')).toHaveText('Loaded parameters from p.txt.');
        await expect(orientation(page, 'output')).toBeChecked();
        await expect(fileName(page)).toHaveText('File: other.csv');
        await expect(inputs(page)).toHaveText(['X']);
        await expect(messages(page).filter({ hasText: 'Cannot load data file: titled.csv.' })).toHaveCount(warnings);
        await expect(messages(page)).toHaveCount(warnings);
      }
    });

    test('it also waits for an earlier parameters file that is slow to read, and for its data', async ({ page }) => {
      await open(page);
      await page.evaluate(() => {
        const read = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = async function (this: File) {
          if (this.name === 'p.txt') await new Promise((resolve) => setTimeout(resolve, 1500));
          return read.call(this);
        };
      });
      await page.locator('#params-file').setInputFiles([parameters('p.txt', 'other.csv', 'X', 'Y', 'output'), OTHER]);
      await page.locator('#params-file').setInputFiles([parameters('p2.txt', 'other.csv', 'Y', 'X', 'input')]);
      await expect(page.locator('#status')).toHaveText('Waiting for the data before loading p2.txt…');
      await expect(page.locator('#status')).toHaveText('Loaded parameters from p2.txt.');
      await settle(page);
      await expect(fileName(page)).toHaveText('File: other.csv');
      await expect(page.locator('#params-file-name')).toHaveText('Parameters loaded from file: p2.txt');
      await expect(inputs(page)).toHaveText(['Y']);
      await expect(orientation(page, 'input')).toBeChecked();
      await expect(messages(page)).toHaveCount(0);
    });

    test('of two, the second is used, and what other data replaces is named', async ({ page }) => {
      const first = parameters('p.txt', 'titled.csv', 'V', 'W', 'output');
      const second = parameters('p2.txt', 'titled.csv', 'W', 'V', 'input');
      await open(page);
      await page.locator('#data-file').setInputFiles([TITLED]);
      await expect(openDialogs(page)).toHaveCount(1);
      await page.locator('#params-file').setInputFiles([first]);
      await page.locator('#params-file').setInputFiles([second]);
      await yes(page);
      await expect(page.locator('#status')).toHaveText('Loaded parameters from p2.txt.');
      await settle(page);
      await expect(page.locator('#params-file-name')).toHaveText('Parameters loaded from file: p2.txt');
      await expect(inputs(page)).toHaveText(['W']);
      await expect(messages(page).filter({ hasText: 'p.txt' })).toHaveCount(0);

      // the second with data of its own replaces both
      await page.locator('#data-file').setInputFiles([TITLED_TOO]);
      await expect(openDialogs(page)).toHaveCount(1);
      await page.locator('#params-file').setInputFiles([first]);
      await page.locator('#params-file').setInputFiles([parameters('p2.txt', 'other.csv', 'X', 'Y', 'input'), OTHER]);
      await expect(page.locator('#status')).toHaveText('Loaded parameters from p2.txt.');
      await settle(page);
      await expect(fileName(page)).toHaveText('File: other.csv');
      await expect(inputs(page)).toHaveText(['X']);
      await expect(messages(page).filter({ hasText: 'p.txt' })).toHaveCount(0);

      // other data: the parameters file is not applied to it, whether it waited or came with its own data
      for (const files of [[first], [first, TITLED]]) {
        await page.locator('#data-file').setInputFiles([TITLED_TOO]);
        await expect(openDialogs(page)).toHaveCount(1);
        await page.locator('#params-file').setInputFiles(files);
        if (files.length > 1) await expect(page.locator('#title-question')).toContainText('Survey 2019');
        await page.locator('#data-file').setInputFiles([OTHER]);
        await expect(messages(page).filter({ hasText: notLoaded })).toHaveCount(1);
        await settle(page);
        await expect(fileName(page)).toHaveText('File: other.csv');
        await expect(page.locator('#params-file-name')).toHaveText('Parameters loaded from file: p2.txt');
        await expect(orientation(page, 'input')).toBeChecked();
        await messages(page).filter({ hasText: notLoaded }).getByRole('button').click();
      }

      // a second one alone, after one with its data, is applied after it
      await page.locator('#params-file').setInputFiles([first, TITLED]);
      await expect(openDialogs(page)).toHaveCount(1);
      await page.locator('#params-file').setInputFiles([second]);
      await yes(page);
      await expect(page.locator('#status')).toHaveText('Loaded parameters from p2.txt.');
      await expect(fileName(page)).toHaveText('File: titled.csv');
      await expect(inputs(page)).toHaveText(['W']);
      await expect(orientation(page, 'input')).toBeChecked();
    });
  });

  test('a file that is not to replace the edits stops nothing, and an example that cannot be loaded leaves no old status', async ({ page }) => {
    const answers = [true, false];
    page.on('dialog', (dialog) => void (answers.shift() ? dialog.accept() : dialog.dismiss()));
    await open(page);
    await page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]').fill('7');
    await page.locator('#data-file').setInputFiles([TITLED]);
    await expect(openDialogs(page)).toHaveCount(1);
    await page.locator('#data-file').setInputFiles([OTHER]);
    await expect.poll(() => answers.length).toBe(0);
    await expect(page.locator('#title-question')).toContainText('Survey 2019');
    await page.locator('#title-dialog').getByRole('button', { name: 'Yes' }).click();
    await expect(fileName(page)).toHaveText('File: titled.csv');

    await page.route('**/samples/book1.json', (route) => route.abort());
    await page.locator('#data-file').setInputFiles([TITLED_TOO]);
    await expect(openDialogs(page)).toHaveCount(1);
    await chooseExample(page, 'book1', 'script');
    await expect(page.locator('#messages')).toContainText('Could not load the example');
    await expect(openDialogs(page)).toHaveCount(0);
    await expect(page.locator('#status')).toHaveText('Ready.');
    await expect(fileName(page)).toHaveText('File: titled.csv');
  });
});

test('saving the edited data as csv', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1\nA,0.1234567,3\nB,4,1\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  await page.locator('input[data-kind="cell"][data-row="1"][data-column="1"]').fill('9.5');
  await expect(page.locator('#data-file-name')).toHaveText('File: data.csv*');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save data', exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('data.csv');
  // the UTF-8 marker (EF BB BF) once, then the data
  const bytes = await bytesOf(download);
  expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)).toBe('\uFEFFDMU,I1,O1\nA,0.1234567,3\nB,4,9.5\n');
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  await expect(page.locator('#data-file-name')).toHaveText('File: data.csv');
});

test('a save that waits for a run: later edits stay unsaved, and cancelling says the file was not saved', async ({ page }) => {
  await open(page);
  await chooseExample(page, 'book1');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Book1/);
  const cellInput = page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]');
  const save = page.getByRole('button', { name: 'Save data', exact: true });
  const alerts = page.getByRole('alert');
  // Four models, so that the run is still going on when the page is used: when it
  // ends, the page shows the solution, and the data and its Save button are hidden.
  for (const value of ['CRS', 'NIRS', 'NDRS']) await page.locator(`input[name="rts"][value="${value}"]`).check();
  await cellInput.fill('11');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  const downloading = page.waitForEvent('download', { timeout: 90_000 });
  await save.click();
  await cellInput.fill('12');
  const text = strFromU8(await bytesOf(await downloading));
  expect(text.split('\n')[1]!.split(',')[1]).toBe('11');
  await expect(alerts.filter({ hasText: 'book1.csv does not have the changes made after you pressed Save' })).toBeVisible();
  await expect(page.locator('#data-file-name')).toHaveText('File: book1.csv*');

  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeEnabled({ timeout: 90_000 });
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await save.click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(alerts.filter({ hasText: 'Could not save the data, because the run was cancelled. Try again.' })).toBeVisible();
  await expect(page.locator('#data-file-name')).toHaveText('File: book1.csv*');
});

test('a save that waits for a run: Undo of a paste meanwhile leaves the table unsaved', async ({ page }) => {
  await open(page);
  await startLongRun(page);
  const original = await cellInput(page, 0, 0).inputValue();
  await paste(page, cellInput(page, 0, 0), '11\n12\n');
  const downloading = page.waitForEvent('download', { timeout: 90_000 });
  await page.getByRole('button', { name: 'Save data', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(cellInput(page, 0, 0)).toHaveValue(original);
  const text = strFromU8(await bytesOf(await downloading));
  expect(text.split('\n')[1]!.split(',')[1]).toBe('11');
  // the file has the pasted value, and the table hasn't
  await expect(page.locator('#data-file-name')).toHaveText('File: book1.csv*');
});

test('a run without inputs reports pyDEA\'s error', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1\nA,1,3\nB,4,1\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#run-error')).toHaveText('Error: Both input and output categories must be specified');
});

test('a worker that can\'t load is tried once per request, and works again when it can', async ({ page }) => {
  await open(page);
  await chooseExample(page, 'book1');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Book1/);
  await page.evaluate(() => {
    const Original = window.Worker;
    const counted = window as unknown as { workers: number; broken: boolean };
    counted.workers = 0;
    counted.broken = true;
    window.Worker = class extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(counted.broken ? new URL('missing-worker.js', location.href) : url, options);
        counted.workers++;
      }
    };
  });
  const workers = () => page.evaluate(() => (window as unknown as { workers: number }).workers);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(1000);
  expect(await workers()).toBe(1);
  await chooseExample(page, 'page181');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Hospitals/);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#run-error')).toContainText('The run failed');
  expect(await workers()).toBe(2);
  await page.evaluate(() => ((window as unknown as { broken: boolean }).broken = false));
  await runAndWait(page);
});

test('a large run shows progress and can be cancelled, and the next run works', async ({ page }) => {
  await open(page);
  await chooseExample(page, 'book1');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Book1/);
  for (const value of ['CRS', 'NIRS', 'NDRS']) await page.locator(`input[name="rts"][value="${value}"]`).check();
  await page.locator('input[name="orientation"][value="both"]').check();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#status')).toHaveText(/^Solving: \d+ of 8000 LPs$/, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#status')).toHaveText('Cancelled.');
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeEnabled();
  for (const value of ['CRS', 'NIRS', 'NDRS']) await page.locator(`input[name="rts"][value="${value}"]`).uncheck();
  await page.locator('input[name="orientation"][value="input"]').check();
  await chooseExample(page, 'page181');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Hospitals/);
  await runAndWait(page);
  await expect(page.getByRole('tab', { name: 'Peers' })).toBeVisible();
});

/** The scores of the one model in a saved xlsx solution file. */
async function savedScores(page: Page, fileName: string): Promise<Map<string, number>> {
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save solution' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(fileName);
  const rows = (await readXlsxFile(await bytesOf(download))).find((s) => s.sheet === 'EfficiencyScores')!.data;
  return new Map(rows.filter((r): r is [string, number] => typeof r[0] === 'string' && typeof r[1] === 'number').map((r) => [r[0], r[1]]));
}

/** Solves Hospitals, then starts a long run of Book1 and cancels it. `before` is called once Book1 is loaded. */
async function solveThenCancel(page: Page, before: () => Promise<unknown>): Promise<void> {
  await open(page);
  await chooseExample(page, 'page181');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Hospitals/);
  await runAndWait(page);
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  await chooseExample(page, 'book1');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Book1/);
  for (const value of ['CRS', 'NIRS', 'NDRS']) await page.locator(`input[name="rts"][value="${value}"]`).check();
  await page.locator('input[name="orientation"][value="both"]').check();
  await before();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#status')).toHaveText(/^Solving: \d+ of 8000 LPs$/, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#status')).toHaveText('Cancelled.');
}

/** Saves the Hospitals results that are still on the page, then runs Book1 with one model. */
async function saveAndRunAgain(page: Page): Promise<void> {
  const reference = JSON.parse(fs.readFileSync(path.join(root, 'tests/reference/pydea/env_rts_page181/reference.json'), 'utf8')) as {
    models: { model: string; dmus: { name: string; efficiency: number }[] }[];
  };
  const { dmus } = reference.models.find((m) => m.model === 'input orientation, VRS')!;
  await page.getByRole('tab', { name: 'Solution*' }).click();
  const scores = await savedScores(page, 'page181_result.xlsx');
  expect([...scores.keys()].sort()).toEqual(dmus.map((d) => d.name).sort());
  for (const d of dmus) expect(Math.abs(scores.get(d.name)! - d.efficiency)).toBeLessThanOrEqual(1e-9);

  for (const value of ['CRS', 'NIRS', 'NDRS']) await page.locator(`input[name="rts"][value="${value}"]`).uncheck();
  await page.locator('input[name="orientation"][value="input"]').check();
  await runAndWait(page);
  await expect(page.locator('#solution-data-file')).toHaveText('Data from file: book1.csv');
}

test('after Cancel, saving and running work without a connection', async ({ page, context }) => {
  await solveThenCancel(page, async () => {
    await context.setOffline(true);
    // not '**/*': in WebKit that also stops blob: addresses, which need no connection
    await page.route(/^https?:/, (route) => route.abort());
  });
  await saveAndRunAgain(page);
});

test('after Cancel, a run works when the worker and solver files have gone from the site', async ({ page }) => {
  await solveThenCancel(page, () => page.route(/solver\.worker.*\.js|\.wasm/, (route) => route.fulfill({ status: 404, body: 'Not found' })));
  await saveAndRunAgain(page);
});

for (const again of ['after', 'before']) {
  test(`Cancel before the solver has loaded: a Run pressed ${again} it has loaded works`, async ({ page }) => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\.wasm/, async (route) => {
      await released;
      await route.continue().catch(() => {}); // the worker that asked may be gone
    });
    await page.goto('./');
    await chooseExample(page, 'page181');
    await expect(page.locator('#status')).toHaveText(/^Loaded the example Hospitals/);
    const run = page.getByRole('button', { name: 'Run', exact: true });
    await run.click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('#status')).toHaveText('Cancelled.');
    await expect(run).toBeEnabled();
    if (again === 'before') await run.click();
    release();
    if (again === 'after') {
      await expect(page.locator('#highs-version')).toHaveText(/^HiGHS 1\./);
      await run.click();
    }
    await expect(page.locator('#status')).toHaveText(/^Solved 1 model in/, { timeout: 60_000 });
    await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
  });
}

for (const [what, files] of [['worker', /solver\.worker.*\.js/], ['solver', /\.wasm/]] as const) {
  test(`a ${what} that can't be downloaded is reported, and the next Run downloads it again`, async ({ page }) => {
    await page.route(files, (route) => route.fulfill({ status: 404, body: 'Not found' }));
    await page.goto('./');
    const alerts = page.getByRole('alert').filter({ hasText: /\S/ });
    await expect(alerts).toHaveText(/The solver could not be loaded: .*could not be downloaded \(HTTP status 404\)/);
    await chooseExample(page, 'page181');
    await expect(page.locator('#status')).toHaveText(/^Loaded the example Hospitals/);
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.locator('#run-error')).toContainText('The run failed');
    await expect(page.locator('#run-error')).toContainText('could not be downloaded');
    await page.unroute(files);
    await runAndWait(page);
    await expect(page.locator('#run-error')).toHaveText('');
  });
}

test('what was said about a file read before the solver has loaded stays', async ({ page }) => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\.wasm/, async (route) => {
    await released;
    await route.continue();
  });
  await page.goto('./');
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I,O\nA,1,3\nB,4,1\n'));
  await expect(page.locator('#status')).toHaveText('Loaded data.csv: 2 DMUs.');
  release();
  await expect(page.locator('#highs-version')).toHaveText(/^HiGHS 1\./);
  await expect(page.locator('#status')).toHaveText('Loaded data.csv: 2 DMUs.');
});

test('files are read and saved without the solver, and only a run fails', async ({ page }) => {
  await page.route(/\.wasm/, (route) => route.fulfill({ status: 404, body: 'Not found' }));
  await page.goto('./');
  await expect(page.locator('#messages')).toContainText('The solver could not be loaded');
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I,O\nA,1,3\nB,4,1\n'));
  await expect(page.locator('#status')).toHaveText('Loaded data.csv: 2 DMUs.');
  await cellInput(page, 0, 0).fill('2');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save data', exact: true }).click();
  expect(strFromU8(await bytesOf(await downloading))).toContain('A,2,3');
  await useAs(page, 0).selectOption('Input');
  await useAs(page, 1).selectOption('Output');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#run-error')).toContainText('could not be downloaded');
  await page.unroute(/\.wasm/);
  await runAndWait(page);
  await expect(page.locator('#run-error')).toHaveText('');
});

test('the version of the solver is shown once a later download worked', async ({ page }) => {
  await page.route(/\.wasm/, (route) => route.fulfill({ status: 404, body: 'Not found' }));
  await page.goto('./');
  await expect(page.locator('#messages')).toContainText('The solver could not be loaded');
  await page.unroute(/\.wasm/);
  await chooseExample(page, 'page181');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Hospitals/);
  await runAndWait(page);
  await expect(page.locator('#highs-version')).toHaveText(/^HiGHS 1\.\d+\.\d+ \(ae2dc9e/);
});

test('the solver loads when the server gives its file another type', async ({ page }) => {
  await page.route(/\.wasm/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'content-type': 'application/octet-stream' } });
  });
  await open(page);
  await chooseExample(page, 'page181');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Hospitals/);
  await runAndWait(page);
});

test('a page in place of the worker script is not kept: the next Run downloads the script again', async ({ page }) => {
  // such as the sign-in page of a wireless network, which comes with status 200
  await page.route(/solver\.worker.*\.js/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><p>Sign in</p>' }));
  await page.goto('./');
  await expect(page.locator('#messages')).toContainText('The solver could not be loaded');
  await page.unroute(/solver\.worker.*\.js/);
  await chooseExample(page, 'page181');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Hospitals/);
  await runAndWait(page);
});

const headingLine = (letter: string) => `Column ${letter} has values but no heading. Type a heading to use it.`;

test('a column with values but no heading is named, and can be used once a heading is typed', async ({ page }) => {
  await open(page);
  // a table starting in column B, with a note of two cells beside it below the data
  await page.locator('#data-file').setInputFiles(csvFile(',DMU,I,,O\n,A,2,5,1\n,B,4,1,3\n,,,,,,Source:,Stats NZ\n'));
  await expect(page.locator('#status')).toHaveText('Loaded data.csv: 2 DMUs.');
  // one warning, a line for each column, as pyDEA's window shows one dialog
  const warning = page.locator('#messages').getByRole('alert');
  await expect(warning).toHaveCount(1);
  const lines = warning.locator('.heading-warning > div');
  await expect(lines).toHaveText(['D', 'G', 'H'].map(headingLine));
  await expect(page.locator('tr.column-controls td[data-column="1"]')).toContainText("Can't use: no heading");

  const header = page.getByRole('textbox', { name: 'Name of category in column 2 (column D of the file)' });
  await expect(header).toHaveValue('');
  await expect(header).toHaveAttribute('placeholder', 'Column D');
  const useAs = page.locator('select[data-kind="role"][data-column="1"]');
  await expect(useAs).toBeDisabled();
  // the note's row has no name, and is not marked
  const name = page.locator('input[data-kind="name"][data-row="2"]');
  await expect(name).toHaveAttribute('aria-invalid', 'false');

  // a heading over the note's column makes its row one that needs a name
  const noteHeader = page.locator('input[data-kind="header"][data-column="4"]');
  await warning.evaluate((element) => element.setAttribute('data-first', ''));
  await noteHeader.fill('N');
  // its line goes, and what is left is not announced again
  await expect(lines).toHaveText(['D', 'G'].map(headingLine));
  await expect(warning).toHaveAttribute('aria-live', 'off');
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await noteHeader.fill('');
  await expect(name).toHaveAttribute('aria-invalid', 'false');

  await header.pressSequentially('New');
  // a line that has gone stays gone, and the warning is not made again
  await expect(lines).toHaveText(['G'].map(headingLine));
  await expect(warning).toHaveAttribute('data-first', '');
  await expect(useAs).toBeEnabled();
  await useAs.selectOption('Input');
  await page.getByRole('combobox', { name: 'Use O as' }).selectOption('Output');
  await runAndWait(page);
  await expect(warning).toHaveCount(0);
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save solution' }).click();
  const sheets = await readXlsxFile(await bytesOf(await downloading));
  // the run used the column that now has a heading
  expect(sheets.find((s) => s.sheet === 'Targets')!.data.flat()).toContain('New');
});

test('messages and labels name a column by its letter in the file', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile(',DMU,I,,O\n,A,2,5,1\n,B,4,1,3\n'));
  await expect(page.locator('#status')).toHaveText('Loaded data.csv: 2 DMUs.');
  const header = page.locator('input[data-kind="header"][data-column="1"]');
  await expect(page.locator('input[data-kind="header"][data-column="2"]')).toHaveAccessibleName('Name of category in column 3 (column E)');
  await header.fill('New');
  await page.getByRole('combobox', { name: 'Use New as' }).selectOption('Input');
  await header.fill('');
  await expect(page.getByRole('combobox', { name: 'Use column D as' })).toHaveValue('input');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#run-error')).toHaveText('Error: Column D is chosen, but it has no heading.');
  // an added column has the next letter, and the others keep theirs when one is removed
  await page.locator('#modify-table summary').click();
  await page.locator('#add-columns').click();
  await expect(page.locator('input[data-kind="header"][data-column="3"]')).toHaveAccessibleName('Name of category in column 4 (column F)');
  await page.getByRole('checkbox', { name: 'Select I for removal' }).check();
  await page.locator('#remove-columns').click();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#run-error')).toHaveText('Error: Column D is chosen, but it has no heading.');
  await expect(page.locator('input[data-kind="header"][data-column="2"]')).toHaveAccessibleName('Name of category in column 3 (column F)');
});

test('the warning about columns without a heading follows the table', async ({ page }) => {
  await open(page);
  const lines = page.locator('#messages .heading-warning > div');
  const load = () => page.locator('#data-file').setInputFiles(csvFile('DMU,I,,,O\nA,2,5,6,1\n'));
  await load();
  await expect(lines).toHaveText(['C', 'D'].map(headingLine));
  // loading again does not stack warnings
  await load();
  await expect(page.locator('#status')).toHaveText('Loaded data.csv: 1 DMUs.');
  await expect(lines).toHaveText(['C', 'D'].map(headingLine));

  // removing a column takes its line, and the last line takes the warning
  await page.locator('#modify-table summary').click();
  await page.getByRole('checkbox', { name: 'Select column C for removal' }).check();
  await page.getByRole('button', { name: 'Remove selected columns' }).click();
  await expect(lines).toHaveText(['D'].map(headingLine));
  await page.locator('input[data-kind="header"][data-column="1"]').fill('J');
  await expect(page.locator('#messages .message')).toHaveCount(0);

  // other data, or none, takes the warning away
  page.on('dialog', (dialog) => dialog.accept());
  await load();
  await expect(lines).toHaveCount(2);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I,O\nA,2,1\n'));
  await expect(page.locator('#messages .message')).toHaveCount(0);
  await load();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.locator('#messages .message')).toHaveCount(0);
});

const semicolons = () => csvFile('DMU;I;O\nA;1.234;987\nB;2.000;1.500\n');

test('a semicolon file that does not show its decimal mark asks once, and Cancel loads nothing', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I,O\nX,3,4\n'));
  await expect(page.locator('#data-file-name')).toHaveText('File: data.csv');
  const dialog = page.getByRole('dialog', { name: 'Decimal mark' });
  const value = (row: number, column: number) => page.locator(`input[data-kind="cell"][data-row="${row}"][data-column="${column}"]`);

  // the question is asked with the keyboard: Enter alone and Escape choose nothing
  const input = page.locator('#data-file');
  for (const key of ['Enter', 'Escape']) {
    await input.focus();
    await input.setInputFiles({ ...semicolons(), name: 'semi.csv' });
    await expect(dialog).toContainText('In this file, is 1.234 one thousand two hundred and thirty-four, or a little more than one?');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press(key);
    await expect(dialog).toBeHidden();
    await expect(input).toBeFocused();
    await expect(page.locator('#status')).toHaveText('Ready.');
    await expect(page.locator('#data-file-name')).toHaveText('File: data.csv');
    await expect(value(0, 0)).toHaveValue('3');
  }

  for (const [answer, first, second] of [
    ['Comma is the decimal mark: 1.234 is read as 1234', '1234', '1500'],
    ['Point is the decimal mark: 1.234 is read as 1.234', '1.234', '1.5'],
  ] as const) {
    await input.focus();
    await input.setInputFiles(semicolons());
    const button = dialog.getByRole('button', { name: answer });
    // reached from Cancel with the keyboard
    for (let i = 0; i < 3 && !(await button.evaluate((b) => b === document.activeElement)); i++) await page.keyboard.press('Shift+Tab');
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#status')).toHaveText('Loaded data.csv: 2 DMUs.');
    await expect(dialog).toBeHidden();
    await expect(value(0, 0)).toHaveValue(first);
    await expect(value(1, 1)).toHaveValue(second);
  }
});

test('the question shows the two readings of the unclear value', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU;I\nA;5.000\n'));
  const dialog = page.getByRole('dialog', { name: 'Decimal mark' });
  await expect(dialog).toContainText('In this file, is 5.000 the number 5000 or the number 5?');
  await expect(dialog.getByRole('button', { name: 'Comma is the decimal mark: 5.000 is read as 5000' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Point is the decimal mark: 5.000 is read as 5' })).toBeVisible();
});

test('mixed decimal marks: the values that do not fit are marked, also beside other problems of the file', async ({ page }) => {
  await open(page);
  // a heading is blank, a row has no name, and both marks are used
  await page.locator('#data-file').setInputFiles(csvFile('DMU;I;;O\nA;2,5;1;3\n;12.34;1;4\n'));
  const dialog = page.getByRole('dialog', { name: 'Decimal mark' });
  await expect(dialog).toContainText('This file writes numbers in two ways. Which is its decimal mark?');
  await expect(dialog.getByRole('button', { name: 'Point is the decimal mark: 2,5 is not a number' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Comma is the decimal mark: 2,5 is read as 2.5' }).click();
  await expect(page.locator('#status')).toHaveText('Loaded data.csv: 2 DMUs.');
  await expect(page.locator('#messages .heading-warning > div')).toHaveText(['C'].map(headingLine));
  await expect(page.locator('input[data-kind="name"][data-row="1"]')).toHaveAttribute('aria-invalid', 'true');
  const bad = page.locator('input[data-kind="cell"][data-row="1"][data-column="0"]');
  await expect(bad).toHaveValue('12.34?');
  await expect(bad).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('tr.column-controls td[data-column="0"]')).toContainText("Can't use: check its cells");
});

test('a data file loaded with its parameters asks for its decimal mark too', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,X,Y\nZ,3,4\n'));
  await page.getByRole('combobox', { name: 'Use X as' }).selectOption('Input');
  const files = [
    { name: 'params.txt', mimeType: 'text/plain', buffer: Buffer.from('<DATA_FILE> {semi.csv}\n<INPUT_CATEGORIES> {I}\n<OUTPUT_CATEGORIES> {O}\n') },
    { ...semicolons(), name: 'semi.csv' },
  ];
  const dialog = page.getByRole('dialog', { name: 'Decimal mark' });
  await page.locator('#params-file').setInputFiles(files);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#status')).toHaveText('Ready.');
  await expect(page.locator('#data-file-name')).toHaveText('File: data.csv');
  await expect(page.locator('#params-file-name')).toHaveText('Parameters loaded from file: none');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['X']);

  await page.locator('#params-file').setInputFiles(files);
  await dialog.getByRole('button', { name: /^Point/ }).click();
  await expect(page.locator('#status')).toHaveText('Loaded parameters from params.txt.');
  await expect(page.locator('#data-file-name')).toHaveText('File: semi.csv');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['I']);
});

const titled = () => ({ ...csvFile('Bank branches 2025,,\n\nDMU,I,O\nA,2,1\nB,4,3\n'), name: 't.csv' });
const before = () => csvFile('DMU,I,O\nX,3,4\n');
const titleQuestion = 'Row 1 looks like a title: Bank branches 2025. Use row 3 as the headings? Row 3 has: DMU, I, O.';
const cellInput = (page: Page, row: number, column: number) => page.locator(`input[data-kind="cell"][data-row="${row}"][data-column="${column}"]`);
const headerInput = (page: Page, column: number) => page.locator(`input[data-kind="header"][data-column="${column}"]`);
const useAs = (page: Page, column: number) => page.locator(`select[data-kind="role"][data-column="${column}"]`);

/** The data, file name, chosen columns and parameters of `before`, loaded and set up. */
async function expectUnchanged(page: Page): Promise<void> {
  await expect(page.locator('#data-file-name')).toHaveText('File: data.csv');
  await expect(cellInput(page, 0, 0)).toHaveValue('3');
  await expect(useAs(page, 0)).toHaveValue('input');
  await expect(page.locator('#input-categories th[scope="row"]')).toHaveText(['I']);
  await expect(page.locator('input[name="rts"][value="VRS"]')).toBeChecked();
}

test('a title above the headings asks: Yes leaves it out, and the dialog works with the keyboard', async ({ page }) => {
  await open(page);
  const input = page.locator('#data-file');
  await input.setInputFiles(before());
  await useAs(page, 0).selectOption('input');
  const dialog = page.getByRole('dialog', { name: 'Title above the headings' });

  // Escape and the Cancel button load nothing, and focus returns
  for (const keys of [['Escape'], ['Tab', 'Tab', 'Enter']]) {
    await input.focus();
    await input.setInputFiles(titled());
    await expect(dialog).toContainText(titleQuestion);
    await expect(dialog.getByRole('button', { name: 'Yes' })).toBeFocused();
    for (const key of keys) await page.keyboard.press(key);
    await expect(dialog).toBeHidden();
    await expect(input).toBeFocused();
    await expect(page.locator('#status')).toHaveText('Ready.');
    await expectUnchanged(page);
    await expect(page.locator('#messages .message')).toHaveCount(0);
  }

  await input.setInputFiles(titled());
  await expect(dialog).toContainText(titleQuestion);
  await page.keyboard.press('Enter');
  // several rows are left out: the warning says which, once
  await expect(page.locator('#status')).toHaveText('Loaded t.csv: 2 DMUs.');
  await expect(headerInput(page, 0)).toHaveValue('I');
  await expect(cellInput(page, 1, 1)).toHaveValue('3');
  await expect(page.locator('#messages .message')).toHaveText(['Note: Kept your choices for I.×', 'Warning: Rows 1 to 2, above the headings, were left out. Saved data will not include them.×']);
});

test('a title row directly above the headings is named in the status', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles({ ...csvFile('Bank branches 2025\nDMU,I,O\nA,2,1\nB,4,3\n'), name: 't.csv' });
  await page.getByRole('dialog', { name: 'Title above the headings' }).getByRole('button', { name: 'Yes' }).click();
  await expect(page.locator('#status')).toHaveText('Loaded t.csv: 2 DMUs. The title in row 1 was left out.');
  await expect(page.locator('#messages .message')).toHaveText(['Warning: Row 1, above the headings, was left out. Saved data will not include it.×']);
});

test('No uses the first row as the headings, and typed headings make the columns usable', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(titled());
  await page.getByRole('dialog', { name: 'Title above the headings' }).getByRole('button', { name: 'No' }).click();
  await expect(page.locator('#status')).toHaveText('Loaded t.csv: 3 DMUs.');
  await expect(page.locator('input[data-kind="dmu-header"]')).toHaveValue('Bank branches 2025');
  await expect(page.locator('#messages .heading-warning > div')).toHaveText([
    'Column B has values but no heading. Type a heading to use it.',
    'Column C has values but no heading. Type a heading to use it.',
  ]);
  // the file's headings row is a row of the table: take it out, then name the columns
  await page.locator('#modify-table summary').click();
  await page.getByRole('checkbox', { name: 'Select DMU for removal' }).check();
  await page.getByRole('button', { name: 'Remove selected rows' }).click();
  await headerInput(page, 0).fill('I');
  await headerInput(page, 1).fill('O');
  await useAs(page, 0).selectOption('input');
  await useAs(page, 1).selectOption('output');
  await runAndWait(page);
});

test('a title is shortened in the question, and is text, not HTML', async ({ page }) => {
  await open(page);
  const title = `<img src=x onerror=alert(1)> ${'long '.repeat(30)}`;
  await page.locator('#data-file').setInputFiles(csvFile(`"${title}\nsecond line"\nDMU,<b>I</b>,O\nA,2,1\n`));
  const question = page.getByRole('dialog', { name: 'Title above the headings' }).locator('p').first();
  await expect(question).toHaveText(`Row 1 looks like a title: <img src=x onerror=alert(1)> ${'long '.repeat(10).trim()}\u2026. Use row 2 as the headings? Row 2 has: DMU, <b>I</b>, O.`);
  await expect(question.locator('img, b')).toHaveCount(0);
});

test('a title in a data file loaded with its parameters: Cancel and a file that cannot be read change nothing', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(before());
  await useAs(page, 0).selectOption('input');
  const params = (data: string) => ({
    name: 'p.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(`<DATA_FILE> {${data}}\n<INPUT_CATEGORIES> {I}\n<OUTPUT_CATEGORIES> {O}\n<RETURN_TO_SCALE> {CRS}\n<DEA_FORM> {env}\n<ORIENTATION> {input}\n`),
  });
  const files = page.locator('#params-file');
  const dialog = page.getByRole('dialog', { name: 'Title above the headings' });
  const expectParamsNotLoaded = async () => {
    await expectUnchanged(page);
    await expect(page.locator('#params-file-name')).toHaveText('Parameters loaded from file: none');
    await expect(page.locator('#status')).toHaveText('Ready.');
  };

  await files.setInputFiles([params('t.csv'), titled()]);
  await expect(dialog).toContainText(titleQuestion);
  await page.keyboard.press('Escape');
  await expectParamsNotLoaded();
  await expect(page.locator('#messages .message')).toHaveCount(0);

  await files.setInputFiles([params('bad.xlsx'), { ...csvFile('not a workbook'), name: 'bad.xlsx' }]);
  await expect(page.locator('#messages .message')).toHaveCount(1);
  await expect(page.locator('#messages .message')).toContainText('cannot be read as an xlsx workbook');
  await expectParamsNotLoaded();

  await files.setInputFiles([params('t.csv'), titled()]);
  await dialog.getByRole('button', { name: 'Yes' }).click();
  await expect(page.locator('#status')).toHaveText('Loaded parameters from p.txt.');
  await expect(page.locator('#data-file-name')).toHaveText('File: t.csv');
  await expect(useAs(page, 1)).toHaveValue('output');
  await expect(page.locator('input[name="rts"][value="CRS"]')).toBeChecked();
});

test('a semicolon file with a title asks about the title first, then the decimal mark, and each Cancel loads nothing', async ({ page }) => {
  await open(page);
  const input = page.locator('#data-file');
  await input.setInputFiles(before());
  await useAs(page, 0).selectOption('input');
  const file = { ...csvFile('Costs, 2,5 NZD;;\nDMU;I;O\nA;1.234;987\nB;2.000;1.500\n'), name: 'semi.csv' };
  const title = page.getByRole('dialog', { name: 'Title above the headings' });
  const decimal = page.getByRole('dialog', { name: 'Decimal mark' });

  await input.setInputFiles(file);
  await expect(title).toContainText('Row 1 looks like a title: Costs, 2,5 NZD. Use row 2 as the headings? Row 2 has: DMU, I, O.');
  await expect(decimal).toBeHidden();
  await title.getByRole('button', { name: 'Cancel' }).click();
  await expect(decimal).toBeHidden();
  await expectUnchanged(page);

  await input.setInputFiles(file);
  await title.getByRole('button', { name: 'Yes' }).click();
  await expect(decimal).toContainText('In this file, is 1.234 one thousand two hundred and thirty-four');
  await decimal.getByRole('button', { name: 'Cancel' }).click();
  await expectUnchanged(page);
  await expect(page.locator('#messages .message')).toHaveCount(0);

  await input.setInputFiles(file);
  await title.getByRole('button', { name: 'Yes' }).click();
  await decimal.getByRole('button', { name: /^Comma is the decimal mark/ }).click();
  await expect(page.locator('#status')).toHaveText('Loaded semi.csv: 2 DMUs. The title in row 1 was left out.');
  await expect(cellInput(page, 0, 0)).toHaveValue('1234');
});

test('saving after a title in merged cells is left out keeps the headings and merged values', async ({ page }) => {
  await open(page);
  // the title is merged across the table, and the first values of A and B are one merged cell
  const workbook = await writeXlsxFile([
    [{ value: 'Bank branches 2025', columnSpan: 3 }, null, null],
    [{ value: 'DMU' }, { value: 'I' }, { value: 'O' }],
    [{ value: 'A' }, { value: 2, rowSpan: 2 }, { value: 1 }],
    [{ value: 'B' }, null, { value: 3 }],
  ]).toArrayBuffer();
  const input = page.locator('#data-file');
  await input.setInputFiles({ name: 'm.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(workbook) });
  await page.getByRole('dialog', { name: 'Title above the headings' }).getByRole('button', { name: 'Yes' }).click();
  await expect(page.locator('#status')).toHaveText(/^Loaded m\.xlsx, sheet .*: 2 DMUs\. The title in row 1 was left out\.$/);

  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save data', exact: true }).click();
  const saved = await bytesOf(await downloading);
  expect((await readXlsxFile(Buffer.from(saved)))[0]!.data).toEqual([
    ['DMU', 'I', 'O'],
    ['A', 2, 1],
    ['B', null, 3],
  ]);
  await input.setInputFiles({ name: 'm.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(saved) });
  await expect(page.locator('#status')).toHaveText(/: 2 DMUs\.$/);
  await expect(headerInput(page, 0)).toHaveValue('I');
  await expect(cellInput(page, 0, 0)).toHaveValue('2');
  await expect(cellInput(page, 1, 1)).toHaveValue('3');
});

/** Opens the example Hospitals with these options, and solves it. */
async function solveHospitals(page: Page, options: { rts: string[]; orientation?: string; twoPhase?: boolean; peel?: boolean }): Promise<void> {
  await open(page);
  await chooseExample(page, 'page181');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Hospitals/);
  for (const value of ['CRS', 'VRS', 'NIRS', 'NDRS']) await page.locator(`input[name="rts"][value="${value}"]`).setChecked(options.rts.includes(value));
  if (options.orientation) await page.locator(`input[name="orientation"][value="${options.orientation}"]`).check();
  await openAdvanced(page);
  if (options.twoPhase) await page.locator('input[value="MAXIMIZE_SLACKS"]').check();
  if (options.peel) await page.locator('input[value="PEEL_THE_ONION"]').check();
  await runAndWait(page);
}

const solutionTab = (page: Page, name: string) => page.locator('#solution-view').getByRole('tab', { name, exact: true });
const modelChoice = (page: Page) => page.locator('#solution-view').getByRole('group', { name: 'Model', exact: true });
/** The open table's box, which is a region named after its tab and model. */
const tableBox = (page: Page) => page.locator('#solution-view').getByRole('region');

test('the scores of all models are side by side, with headings for screen readers', async ({ page }) => {
  await solveHospitals(page, { rts: ['CRS', 'VRS'] });
  await expect(page.locator('#solution-view').getByRole('tab')).toHaveText(['Efficiency', 'Peers', 'Peer count', 'Weights', 'Weighted data', 'Targets', 'Parameters']);
  await expect(solutionTab(page, 'Efficiency')).toHaveAttribute('aria-selected', 'true');
  await expect(modelChoice(page)).toHaveCount(0);
  const box = page.getByRole('region', { name: 'Efficiency', exact: true });
  await expect(box.locator('th[scope="colgroup"]')).toHaveText(['Input orientation']);
  await expect(box.locator('th[scope="col"]')).toHaveText(['DMU', 'CRS', 'VRS', 'Returns to scale']);
  const row = box.getByRole('row', { name: /^H4 / });
  await expect(row.getByRole('rowheader')).toHaveText('H4');
  await expect(row.getByRole('cell')).toHaveText(['0.701828', '0.851160', 'IRS']);
});

test('the model chosen on one tab is shown on the others', async ({ page }) => {
  await solveHospitals(page, { rts: ['CRS', 'VRS'], twoPhase: true, peel: true });
  await solutionTab(page, 'Peers').click();
  const models = modelChoice(page).getByRole('radio');
  const label = (rts: string) => `Input orientation, ${rts}`;
  await expect(models).toHaveCount(4);
  await expect(page.getByRole('radio', { name: label('CRS'), exact: true })).toBeChecked();
  await expect(tableBox(page)).toHaveAccessibleName(`Peers: ${label('CRS')}`);
  // with the keyboard, the focus stays on the choice
  await models.first().focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  const vrs = page.getByRole('radio', { name: label('VRS'), exact: true });
  await expect(vrs).toBeFocused();
  await expect(tableBox(page)).toHaveAccessibleName(`Peers: ${label('VRS')}`);
  await solutionTab(page, 'Targets').click();
  await expect(vrs).toBeChecked();
  await expect(tableBox(page)).toHaveAccessibleName(`Targets: ${label('VRS')}`);

  // second phases have no onion ranks: that tab shows the first phase of the same model, and the choice stays
  await page.getByRole('radio', { name: label('VRS second phase') }).check();
  await solutionTab(page, 'Onion rank').click();
  await expect(models).toHaveCount(2);
  await expect(tableBox(page)).toHaveAccessibleName(`Onion rank: ${label('VRS')}`);
  await expect(vrs).toBeChecked();
  await solutionTab(page, 'Parameters').click();
  await expect(modelChoice(page)).toHaveCount(0);
  await solutionTab(page, 'Peers').click();
  await expect(tableBox(page)).toHaveAccessibleName(`Peers: ${label('VRS second phase')}`);

  // saving doesn't change what is shown
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save solution' }).click();
  await downloading;
  await expect(page.locator('#solution-status')).toHaveText('Solution saved');
  await expect(tableBox(page)).toHaveAccessibleName(`Peers: ${label('VRS second phase')}`);
});

test('with a second phase chosen, Onion rank shows its first phase, also of the other orientation', async ({ page }) => {
  await solveHospitals(page, { rts: ['CRS', 'VRS'], orientation: 'both', twoPhase: true, peel: true });
  const rankOf = async (model: string, shown: string) => {
    await solutionTab(page, 'Peers').click();
    await page.getByRole('radio', { name: model, exact: true }).check();
    await solutionTab(page, 'Onion rank').click();
    await expect(tableBox(page)).toHaveAccessibleName(`Onion rank: ${shown}`);
    await solutionTab(page, 'Targets').click();
    await expect(tableBox(page)).toHaveAccessibleName(`Targets: ${model}`);
  };
  await rankOf('Output orientation, VRS second phase', 'Output orientation, VRS');
  await rankOf('Output orientation, CRS second phase', 'Output orientation, CRS');
  await rankOf('Input orientation, VRS second phase', 'Input orientation, VRS');

  // a model chosen on Onion rank is the one on the other tabs
  await solutionTab(page, 'Onion rank').click();
  await page.getByRole('radio', { name: 'Output orientation, CRS', exact: true }).check();
  await solutionTab(page, 'Peers').click();
  await expect(tableBox(page)).toHaveAccessibleName('Peers: Output orientation, CRS');
});

test('there is no choice of a model when there is only one', async ({ page }) => {
  await solveHospitals(page, { rts: ['VRS'] });
  for (const name of ['Peers', 'Peer count', 'Weights', 'Weighted data', 'Targets', 'Parameters']) {
    await solutionTab(page, name).click();
    await expect(tableBox(page).getByRole('row').nth(1)).toBeVisible();
    await expect(modelChoice(page)).toHaveCount(0);
  }
});

test('a status instead of a score is explained below the table', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1\nA,1,1\nB,2,3\nC,4,4\n'));
  await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  await page.getByRole('combobox', { name: 'Use I1 as' }).selectOption('Input');
  await page.getByRole('combobox', { name: 'Use O1 as' }).selectOption('Output');
  await runAndWait(page);
  const meanings = page.locator('#solution-view .status-meanings');
  await expect(meanings).toHaveCount(0);
  await openAdvanced(page);
  await page.locator('input[value="USE_SUPER_EFFICIENCY"]').check();
  await runAndWait(page);
  await expect(scoreOf(page, 'C')).toHaveText('Infeasible');
  await expect(meanings).toHaveText('Infeasible: No score exists for this DMU with these settings.');
  await solutionTab(page, 'Targets').click();
  // the note of super efficiency is above the headings
  await expect(tableBox(page)).toContainText('Super efficiency: for a DMU with efficiency above 1, targets and slacks refer to the frontier of the other DMUs.');
  await expect(meanings.filter({ visible: true })).toHaveText('Infeasible: No score exists for this DMU with these settings.');
});

test('16 models fit on the page, and their box scrolls with the arrow keys', async ({ page }) => {
  await solveHospitals(page, { rts: ['CRS', 'VRS', 'NIRS', 'NDRS'], orientation: 'both', twoPhase: true });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const box = page.getByRole('region', { name: 'Efficiency', exact: true });
  await expect(box.locator('thead tr').last().locator('th')).toHaveCount(19);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await box.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => box.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
  // the choice of 16 models goes over several lines
  await solutionTab(page, 'Peers').click();
  await expect(modelChoice(page).getByRole('radio')).toHaveCount(16);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await tableBox(page).focus();
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => tableBox(page).evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
});

test('a long table has pages of 200 rows', async ({ page }) => {
  await open(page);
  await chooseExample(page, 'book1');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example Book1/);
  await runAndWait(page);
  const rows = tableBox(page).locator('tbody tr');
  const pages = page.getByRole('navigation', { name: 'Efficiency pages' });
  await expect(rows).toHaveCount(200);
  await expect(pages).toContainText('Page 1 of 5');
  const names = async () => rows.locator('th').allTextContents();
  const first = await names();
  // with the keyboard: a click doesn't focus a button in Safari
  await pages.getByRole('button', { name: 'Next page' }).press('Enter');
  await expect(pages).toContainText('Page 2 of 5');
  await expect(pages.getByRole('button', { name: 'Next page' })).toBeFocused();
  await expect(rows).toHaveCount(200);
  expect((await names()).filter((name) => first.includes(name))).toEqual([]);
});

test.describe('results that are out of date', () => {
  const notice = (page: Page) => page.locator('#solution-notice');
  const outOfDate = (changed: string) => `These results are out of date. You changed ${changed} after this run. Press Run to update them.`;
  const cellOf = (page: Page, row: number, column: number) => page.locator(`input[data-kind="cell"][data-row="${row}"][data-column="${column}"]`);
  const dataTab = (page: Page) => page.getByRole('tab', { name: 'Data', exact: true }).click();

  /** Solves a small file with the columns I1 and O1, and X that is not used. */
  async function solveSmall(page: Page): Promise<void> {
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1,X\nA,1,3,5\nB,4,1,6\nC,2,4,7\n'));
    await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
    await page.getByRole('combobox', { name: 'Use I1 as', exact: true }).selectOption('Input');
    await page.getByRole('combobox', { name: 'Use O1 as', exact: true }).selectOption('Output');
    await runAndWait(page);
    await expect(notice(page)).toHaveText('');
  }

  test('the notice says what changed, and goes when it is undone or after a run', async ({ page }) => {
    await solveSmall(page);
    await expect(notice(page)).toHaveAttribute('role', 'status');
    const crs = page.locator('input[name="rts"][value="CRS"]');
    await crs.check();
    await expect(notice(page)).toBeVisible();
    await expect(notice(page)).toHaveText(outOfDate('the settings'));
    await dataTab(page);
    await cellOf(page, 0, 0).fill('2');
    await expect(notice(page)).toHaveText(outOfDate('the data and the settings'));
    await crs.uncheck();
    await expect(notice(page)).toHaveText(outOfDate('the data'));
    await cellOf(page, 0, 0).fill('1');
    await expect(notice(page)).toHaveText('');

    // a column that is not used does not count, until it is chosen
    await cellOf(page, 0, 2).fill('9');
    await expect(notice(page)).toHaveText('');
    const use = page.getByRole('combobox', { name: 'Use X as', exact: true });
    await use.selectOption('Input');
    await expect(notice(page)).toHaveText(outOfDate('the settings'));
    await use.selectOption('Not used');
    await expect(notice(page)).toHaveText('');

    const name = page.locator('input[data-kind="name"][data-row="1"]');
    await name.fill('D');
    await expect(notice(page)).toHaveText(outOfDate('the data'));
    await runAndWait(page);
    await expect(notice(page)).toHaveText('');
  });

  test('every setting counts, also the marks and the tolerance', async ({ page }) => {
    await solveSmall(page);
    await openAdvanced(page);
    for (const box of [page.getByLabel('I1 is weakly disposable'), page.locator('input[value="PEEL_THE_ONION"]')]) {
      await box.check();
      await expect(notice(page)).toHaveText(outOfDate('the settings'));
      await box.uncheck();
      await expect(notice(page)).toHaveText('');
    }
    await page.locator('#tolerance').fill('0.1');
    await expect(notice(page)).toHaveText(outOfDate('the settings'));
    await page.locator('#tolerance').fill('0');
    await expect(notice(page)).toHaveText('');
  });

  test('a restriction counts once it is typed, before it is validated', async ({ page }) => {
    await solveSmall(page);
    await page.getByRole('tab', { name: 'Weights editor' }).click();
    const box = page.getByLabel('Enter absolute weight restrictions:');
    await box.pressSequentially('I1 <= 1');
    await expect(notice(page)).toHaveText(outOfDate('the settings'));
    await box.fill('');
    await expect(notice(page)).toHaveText('');
    await box.fill('I1 <= 1');
    await runAndWait(page);
    await expect(notice(page)).toHaveText('');
    await expect(page.locator('#solution-options')).toHaveText('Advanced options used: 1 weight restriction');
    await box.fill('I1 <= 2');
    await expect(notice(page)).toHaveText(outOfDate('the settings'));
  });

  test('loading a parameters file with the same settings written differently changes nothing', async ({ page }) => {
    await solveSmall(page);
    await page.locator('input[name="rts"][value="CRS"]').check();
    await runAndWait(page);
    const file = (rts: string) => ({
      name: 'p.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(`<DATA_FILE> {data.csv}\n<INPUT_CATEGORIES> {I1 ;}\n<OUTPUT_CATEGORIES> {O1;}\n<DEA_FORM> {env}\n<ORIENTATION> {input}\n<RETURN_TO_SCALE> {${rts}}\n<MULTIPLIER_MODEL_TOLERANCE> {0.0}\n`),
    });
    for (const [rts, text] of [['both', ''], ['vrs', outOfDate('the settings')], ['VRS; crs', '']] as const) {
      await page.locator('#status').evaluate((status) => (status.textContent = ''));
      await page.locator('#params-file').setInputFiles([file(rts)]);
      await expect(page.locator('#status')).toHaveText('Loaded parameters from p.txt.');
      await expect(notice(page)).toHaveText(text);
    }
  });

  for (const [what, changed, change] of [
    ['a used row is removed', 'the data', async (page) => {
      await page.locator('#modify-table > summary').click();
      await page.locator('input[data-kind="select-row"][data-row="1"]').check();
      await page.getByRole('button', { name: 'Remove selected rows' }).click();
    }],
    ['a used column is removed', 'the data and the settings', async (page) => {
      await page.locator('#modify-table > summary').click();
      await page.locator('input[data-kind="select-column"][data-column="0"]').check();
      await page.getByRole('button', { name: 'Remove selected columns' }).click();
    }],
    ['all data is cleared', 'the data and the settings', async (page) => {
      page.on('dialog', (dialog) => void dialog.accept());
      await page.locator('#modify-table > summary').click();
      await page.getByRole('button', { name: 'Clear all' }).click();
    }],
    ['an example is loaded', 'the data and the settings', async (page) => {
      await chooseExample(page, 'page181');
      await expect(page.locator('#status')).toHaveText(/^Loaded the example Hospitals/);
    }],
    ['a used heading is renamed', 'the data and the settings', async (page) => {
      await page.locator('input[data-kind="header"][data-column="0"]').fill('Staff');
    }],
  ] as [string, string, (page: Page) => Promise<void>][]) {
    test(`the notice shows when ${what}`, async ({ page }) => {
      await solveSmall(page);
      await dataTab(page);
      await change(page);
      await expect(notice(page)).toHaveText(outOfDate(changed));
    });
  }

  test('the notice is written once while more is typed, so that a screen reader announces it once', async ({ page }) => {
    await solveSmall(page);
    await dataTab(page);
    await notice(page).evaluate((element) => {
      const counted = element as HTMLElement & { writes: number };
      counted.writes = 0;
      new MutationObserver(() => counted.writes++).observe(element, { childList: true, characterData: true, subtree: true });
    });
    const writes = () => notice(page).evaluate((element) => (element as HTMLElement & { writes: number }).writes);
    const cell = cellOf(page, 0, 0);
    await cell.press('End');
    await cell.pressSequentially('2345');
    await expect(cell).toHaveValue('12345');
    await expect(notice(page)).toHaveText(outOfDate('the data'));
    expect(await writes()).toBe(1);
  });

  test('a run that fails keeps the earlier results with the notice, and they are saved with their own parameters', async ({ page }) => {
    await solveSmall(page);
    await openAdvanced(page);
    await page.locator('input[value="USE_SUPER_EFFICIENCY"]').check();
    await dataTab(page);
    await page.getByRole('combobox', { name: 'Use I1 as', exact: true }).selectOption('Not used');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.locator('#run-error')).toHaveText('Error: Both input and output categories must be specified');
    await page.getByRole('tab', { name: 'Solution*' }).click();
    await expect(notice(page)).toHaveText(outOfDate('the settings'));
    // the line is about the run, not the settings now
    await expect(page.locator('#solution-options')).toBeHidden();
    await expect(tableBox(page).getByRole('rowheader')).toHaveText(['A', 'B', 'C']);

    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save solution' }).click();
    const sheets = await readXlsxFile(await bytesOf(await downloading));
    const saved = new Map(sheets.find((s) => s.sheet === 'Parameters')!.data.map((row) => [row[0], row[1]]));
    expect(saved.get('INPUT_CATEGORIES')).toBe('I1');
    expect(saved.get('USE_SUPER_EFFICIENCY') ?? '').toBe('');
    await expect(notice(page)).toHaveText(outOfDate('the settings'));
  });

  test('a cancelled run keeps the earlier results with the notice', async ({ page }) => {
    await solveThenCancel(page, async () => {});
    await page.getByRole('tab', { name: 'Solution*' }).click();
    await expect(notice(page)).toHaveText(outOfDate('the data and the settings'));
    await expect(page.locator('#solution-data-file')).toHaveText('Data from file: page181.csv');
    await expect(tableBox(page).getByRole('rowheader', { name: 'H1', exact: true })).toBeVisible();
  });

  test('a change while the run is going on marks its results', async ({ page }) => {
    await open(page);
    await chooseExample(page, 'book1');
    await expect(page.locator('#status')).toHaveText(/^Loaded the example Book1/);
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.locator('#cancel')).toBeEnabled();
    await cellOf(page, 0, 0).fill('11');
    await expect(page.locator('#status')).toHaveText(/^Solved 1 model in/, { timeout: 90_000 });
    await expect(notice(page)).toHaveText(outOfDate('the data'));
  });

  test('a line lists the advanced options of the run', async ({ page }) => {
    await solveSmall(page);
    const line = page.locator('#solution-options');
    await expect(line).toBeHidden();
    await openAdvanced(page);
    await page.locator('input[value="USE_SUPER_EFFICIENCY"]').check();
    await page.getByRole('tab', { name: 'Weights editor' }).click();
    await page.getByLabel('Enter absolute weight restrictions:').fill('I1 <= 9\nO1 <= 9');
    await expect(line).toBeHidden();
    await runAndWait(page);
    await expect(line).toBeVisible();
    await expect(line).toHaveText('Advanced options used: Super efficiency, 2 weight restrictions');
    await page.locator('#tab-params').click();
    await page.locator('input[value="USE_SUPER_EFFICIENCY"]').uncheck();
    await expect(line).toHaveText('Advanced options used: Super efficiency, 2 weight restrictions');
  });
});

test.describe('advanced options', () => {
  const section = (page: Page) => page.locator('#advanced');
  const heading = (page: Page) => page.locator('#advanced > summary');
  const option = (page: Page, name: string, value: string) => page.locator(`input[name="${name}"][value="${value}"]`);
  const parameters = (rows: string) => ({
    name: 'p.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(`<DATA_FILE> {data.csv}\n<INPUT_CATEGORIES> {I1}\n<OUTPUT_CATEGORIES> {O1}\n<RETURN_TO_SCALE> {VRS}\n<MULTIPLIER_MODEL_TOLERANCE> {0}\n${rows}`),
  });
  const data = csvFile('DMU,I1,O1\nA,1,3\nB,4,1\nC,2,4\n');

  async function load(page: Page, rows: string): Promise<void> {
    await open(page);
    await page.locator('#params-file').setInputFiles([parameters(rows), data]);
    await expect(page.locator('#status')).toHaveText('Loaded parameters from p.txt.');
  }

  test('the section starts closed, and opens with the keyboard', async ({ page }) => {
    await open(page);
    await expect(section(page)).not.toHaveAttribute('open');
    await expect(heading(page)).toHaveText('Advanced options None on');
    await expect(option(page, 'measure', 'SBM')).toBeHidden();
    await expect(option(page, 'rts', 'CRS')).toBeVisible();
    await expect(option(page, 'orientation', 'non')).toBeHidden();
    await heading(page).focus();
    await page.keyboard.press('Enter');
    await expect(option(page, 'measure', 'SBM')).toBeVisible();
    await expect(page.locator('#advanced .why').filter({ visible: true })).toHaveCount(0);
  });

  test('the columns in the model are listed above the options', async ({ page }) => {
    await open(page);
    await expect(page.locator('#model-inputs')).toHaveText('None. Choose Input in the Use column as row above a column of the data table.');
    await expect(page.locator('#model-outputs')).toHaveText('None. Choose Output in the Use column as row above a column of the data table.');
    await chooseExample(page, 'page181');
    await expect(page.locator('#model-inputs')).toHaveText('Doctors, Nurses');
    await expect(page.locator('#model-outputs')).toHaveText('Outpatients, Inpatients');
  });

  test('loading a parameters file leaves the section closed, and its heading lists what is on', async ({ page }) => {
    await load(page, '<USE_SUPER_EFFICIENCY> {yes}\n<ABS_WEIGHT_RESTRICTIONS> {I1 <= 9; O1 <= 9}\n');
    await expect(section(page)).not.toHaveAttribute('open');
    await expect(heading(page)).toHaveText('Advanced options On: Super efficiency, 2 weight restrictions');
  });

  test('the heading follows every change, and the section stays open', async ({ page }) => {
    await load(page, '');
    await expect(heading(page)).toHaveText('Advanced options None on');
    await openAdvanced(page);
    await option(page, 'form', 'multi').check();
    await expect(heading(page)).toHaveText('Advanced options On: Multiplier form');
    await page.locator('#tolerance').fill('0.1');
    await expect(heading(page)).toHaveText('Advanced options On: Multiplier form, Tolerance 0.1');
    await option(page, 'form', 'env').check();
    await page.getByLabel('I1 is weakly disposable').check();
    await expect(heading(page)).toHaveText('Advanced options On: 1 weakly disposable column');
    // the mark goes with the column
    await page.getByRole('combobox', { name: 'Use I1 as', exact: true }).selectOption('Not used');
    await expect(heading(page)).toHaveText('Advanced options None on');
    // a restriction counts once it is typed, as in the notice above the results, and validating it changes nothing
    await page.getByRole('tab', { name: 'Weights editor' }).click();
    await page.getByLabel('Enter absolute weight restrictions:').fill('O1 <= 9');
    await expect(heading(page)).toHaveText('Advanced options On: 1 weight restriction');
    await page.getByRole('button', { name: 'Validate weight restrictions' }).click();
    await expect(heading(page)).toHaveText('Advanced options On: 1 weight restriction');
    await page.locator('#data-file').setInputFiles(csvFile('DMU,X,Y\nA,1,3\n'));
    await expect(heading(page)).toHaveText('Advanced options None on');
    await expect(section(page)).toHaveAttribute('open');
  });

  test('SBM shows Non-oriented, and says why other options are not available', async ({ page }) => {
    await open(page);
    await openAdvanced(page);
    const blocked = [option(page, 'form', 'multi'), option(page, 'flag', 'MAXIMIZE_SLACKS'), option(page, 'flag', 'USE_SUPER_EFFICIENCY')];
    const reasons = section(page).locator('.why').filter({ visible: true });
    await option(page, 'measure', 'SBM').check();
    await expect(option(page, 'orientation', 'non')).toBeVisible();
    await expect(reasons).toHaveText(['Not available with SBM', 'Not available with SBM', 'Not available with SBM']);
    for (const control of blocked) {
      await expect(control).toBeDisabled();
      await expect(control).toHaveAccessibleDescription('Not available with SBM');
    }
    await option(page, 'measure', 'radial').check();
    await expect(option(page, 'orientation', 'non')).toBeHidden();
    await expect(reasons).toHaveCount(0);
    for (const control of blocked) await expect(control).toHaveAccessibleDescription('');
    await option(page, 'form', 'multi').check();
    await expect(reasons).toHaveText(['Needs the envelopment form']);
    await expect(blocked[1]!).toHaveAccessibleDescription('Needs the envelopment form');
  });

  test('a loaded combination that the page does not offer can be undone, and the reasons fit it', async ({ page }) => {
    await load(page, '<MODEL_TYPE> {SBM}\n<DEA_FORM> {multi}\n<USE_SUPER_EFFICIENCY> {yes}\n');
    await expect(heading(page)).toHaveText('Advanced options On: SBM, Multiplier form, Super efficiency');
    await openAdvanced(page);
    const reasons = section(page).locator('.why').filter({ visible: true });
    // only two phase is blocked: the others are on, and can be turned off
    await expect(reasons).toHaveText(['Not available with SBM']);
    await expect(option(page, 'flag', 'MAXIMIZE_SLACKS')).toHaveAccessibleDescription('Not available with SBM');
    await option(page, 'flag', 'USE_SUPER_EFFICIENCY').uncheck();
    await expect(option(page, 'flag', 'USE_SUPER_EFFICIENCY')).toHaveAccessibleDescription('Not available with SBM');

    // Non-oriented without SBM: shown until another orientation is chosen
    await load(page, '<MODEL_TYPE> {radial}\n<ORIENTATION> {non}\n');
    await expect(option(page, 'orientation', 'non')).toBeVisible();
    await expect(option(page, 'orientation', 'non')).toBeChecked();
    await option(page, 'orientation', 'input').check();
    await expect(option(page, 'orientation', 'non')).toBeHidden();
  });

  test('an error about the tolerance says where it is, and leaves the section closed', async ({ page }) => {
    await load(page, '<DEA_FORM> {multi}\n');
    await openAdvanced(page);
    await page.locator('#tolerance').fill('');
    await heading(page).click();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.locator('#run-error')).toHaveText(
      'Error: Parameter <MULTIPLIER_MODEL_TOLERANCE> must be set for the multiplier form, for example to 0. Change Multiplier tolerance under Advanced options on the Parameters tab.',
    );
    await expect(section(page)).not.toHaveAttribute('open');
  });

  test('the note about the score names the tolerance, and goes with SBM', async ({ page }) => {
    await open(page);
    await openAdvanced(page);
    const form = page.getByRole('group', { name: 'Form', exact: true });
    const note = 'Both calculate the same score if the multiplier tolerance is 0.';
    await expect(page.locator('#form-note')).toBeVisible();
    await expect(form).toHaveAccessibleDescription(note);
    await option(page, 'measure', 'SBM').check();
    await expect(page.locator('#form-note')).toBeHidden();
    await expect(form).toHaveAccessibleDescription('');
    await option(page, 'measure', 'radial').check();
    await expect(page.locator('#form-note')).toBeVisible();
    await expect(form).toHaveAccessibleDescription(note);
  });

  test('Non-oriented without SBM says where to choose SBM', async ({ page }) => {
    await load(page, '<MODEL_TYPE> {radial}\n<ORIENTATION> {non}\n');
    const non = option(page, 'orientation', 'non');
    const why = 'Needs SBM: choose it as the Measure under Advanced options';
    await expect(page.locator('#non-oriented-why')).toBeVisible();
    await expect(non).toHaveAccessibleDescription(why);
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.locator('#run-error')).toContainText('Orientation <non>');
    await expect(page.locator('#non-oriented-why')).toHaveText(why);
    await expect(section(page)).not.toHaveAttribute('open');
    await openAdvanced(page);
    await option(page, 'measure', 'SBM').check();
    await expect(non).toBeChecked();
    await expect(page.locator('#non-oriented-why')).toBeHidden();
    await expect(non).toHaveAccessibleDescription('');
  });

  test('the table of marks says which columns are inputs and which are outputs', async ({ page }) => {
    await open(page);
    await chooseExample(page, 'page181');
    await expect(page.locator('#model-inputs')).toHaveText('Doctors, Nurses');
    await openAdvanced(page);
    for (const [name, columns] of [['Inputs', ['Doctors', 'Nurses']], ['Outputs', ['Outpatients', 'Inpatients']]] as const) {
      const group = section(page).getByRole('rowgroup', { name, exact: true });
      await expect(group.locator('th[scope="rowgroup"]')).toHaveText(name);
      await expect(group.locator('th[scope="rowgroup"]')).toBeVisible();
      await expect(group.locator('th[scope="row"]')).toHaveText([...columns]);
    }
  });

  test('each option says what it does', async ({ page }) => {
    await open(page);
    await openAdvanced(page);
    const texts = [
      ['rts', 'CRS', 'CRS: Constant'],
      ['rts', 'VRS', 'VRS: Variable'],
      ['rts', 'NIRS', 'NIRS: Non-increasing'],
      ['rts', 'NDRS', 'NDRS: Non-decreasing'],
      ['orientation', 'input', 'Input: Reduce inputs'],
      ['orientation', 'output', 'Output: Increase outputs'],
      ['orientation', 'both', 'Both'],
      ['measure', 'radial', 'Radial: Change all inputs or outputs in proportion'],
      ['measure', 'SBM', 'SBM: Measure the slack of each one'],
      ['form', 'env', 'Envelopment: Compare with peers'],
      ['form', 'multi', 'Multiplier: Find weights'],
      ['flag', 'MAXIMIZE_SLACKS', 'Two phase: Maximise slacks in a second step'],
      ['flag', 'USE_SUPER_EFFICIENCY', 'Super efficiency: Rank the efficient DMUs'],
      ['flag', 'PEEL_THE_ONION', 'Peel the onion: Sort DMUs into tiers'],
      ['missing', 'dummy values', 'Dummy values: Score it without the missing value'],
    ] as const;
    for (const [name, value, text] of texts) await expect(option(page, name, value)).toHaveAccessibleName(text);
    await expect(page.locator('#tolerance')).toHaveAccessibleName('Multiplier tolerance: The smallest weight allowed');
    await option(page, 'measure', 'SBM').check();
    await expect(option(page, 'orientation', 'non')).toHaveAccessibleName('Non-oriented: Both at once (SBM only)');
  });

  test('at 320 pixels the open section fits', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await open(page);
    await chooseExample(page, 'page181');
    await expect(page.locator('#model-inputs')).toHaveText('Doctors, Nurses');
    await openAdvanced(page);
    await option(page, 'measure', 'SBM').check();
    const panel = page.locator('#panel-params');
    expect(await panel.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  });
});

test.describe('pasting from Excel', () => {
  const WARDS = 'DMU,Staff,Beds,Patients\nA,20,15,10\nB,19,13,15\nC,25,16,16\n';
  const WARDS_COPIED = 'DMU\tStaff\tBeds\tPatients\r\nA\t20\t15\t10\r\nB\t19\t13\t15\r\nC\t25\t16\t16\r\n';
  const nameInput = (page: Page, row: number) => page.locator(`input[data-kind="name"][data-row="${row}"]`);
  const corner = (page: Page) => page.locator('#dmu-header');
  const pasted = (page: Page) => page.locator('#paste-message');
  const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true });
  const inputs = (page: Page) => page.locator('#input-categories th[scope="row"]');
  const fileName = (page: Page) => page.locator('#data-file-name');
  const absoluteBox = (page: Page) => page.locator('#weights-ABS_WEIGHT_RESTRICTIONS');
  const dialog = (page: Page) => page.getByRole('dialog', { name: 'Decimal mark' });

  async function loadWards(page: Page): Promise<void> {
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile(WARDS));
    await expect(page.locator('#status')).toHaveText('Loaded data.csv: 3 DMUs.');
  }

  /** The texts of the table, with the headings. */
  const tableTexts = (page: Page) =>
    page.locator('table.data').evaluate((table) =>
      [...table.querySelectorAll('tr.headers, tbody tr')].map((row) => [...row.querySelectorAll<HTMLInputElement>('input[type="text"]')].map((input) => input.value)),
    );

  /** Collects the questions of window.confirm, and answers them. */
  function answerConfirm(page: Page, accept: boolean): string[] {
    const asked: string[] = [];
    page.on('dialog', (question) => {
      asked.push(question.message());
      void (accept ? question.accept() : question.dismiss());
    });
    return asked;
  }

  test('the hint says how', async ({ page }) => {
    await open(page);
    await expect(page.locator('#paste-hint')).toHaveText('You can also paste cells copied from Excel: click the cell where they should start, then press Ctrl+V (⌘V on a Mac).');
  });

  test('a whole table in the empty page, then a run', async ({ page }) => {
    await open(page);
    const asked = answerConfirm(page, true);
    expect(await paste(page, corner(page), WARDS_COPIED)).toBe(true);
    await expect(pasted(page)).toContainText('Pasted 4 rows and 4 columns.');
    await expect(pasted(page)).toHaveAttribute('role', 'status');
    await expect(fileName(page)).toHaveText('File: none (not saved)');
    await expect(corner(page)).toBeFocused();
    expect(await tableTexts(page)).toEqual(WARDS.trim().split('\n').map((line) => line.split(',')));
    expect(asked).toEqual([]);
    await useAs(page, 0).selectOption('Input');
    await useAs(page, 2).selectOption('Output');
    await runAndWait(page);
    await expect(page.getByRole('tab', { name: 'Efficiency', exact: true })).toBeVisible();
  });

  test('results of a pasted table are named after data, until it is saved under a name', async ({ page }) => {
    await open(page);
    await paste(page, corner(page), WARDS_COPIED);
    await useAs(page, 0).selectOption('Input');
    await useAs(page, 2).selectOption('Output');
    const savedName = async () => {
      await runAndWait(page);
      await page.locator('#tab-solution').click();
      const downloading = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Save solution' }).click();
      return (await downloading).suggestedFilename();
    };
    expect(await savedName()).toBe('data_result.xlsx');
    await page.locator('input[name="solution-format"][value="csv"]').check();
    expect(await savedName()).toBe('data_result.zip');

    await page.locator('#tab-data').click();
    await page.locator('#data-save').click();
    await page.locator('#save-name').fill('wards');
    await page.locator('#save-dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await expect(fileName(page)).toHaveText('File: wards.xlsx');
    expect(await savedName()).toBe('wards_result.zip');
  });

  test('a whole table over chosen columns in another order keeps the choices by heading', async ({ page }) => {
    await loadWards(page);
    await useAs(page, 0).selectOption('Input');
    await useAs(page, 1).selectOption('Input');
    await useAs(page, 2).selectOption('Output');
    await absoluteBox(page).evaluate((box) => {
      (box as HTMLTextAreaElement).value = 'Staff <= 0.5';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await paste(page, corner(page), 'DMU\tPatients\tStaff\nX\t1\t2\nY\t3\t4\n');
    await expect(useAs(page, 0)).toHaveValue('output');
    await expect(useAs(page, 1)).toHaveValue('input');
    await expect(inputs(page)).toHaveText(['Staff']);
    await expect(absoluteBox(page)).toHaveValue('Staff <= 0.5');
    await expect(page.locator('#messages .message')).toHaveText(['Warning: Kept your choices for Staff and Patients. Not in the pasted table: Beds.×']);
    await expect(nameInput(page, 2)).toHaveCount(0);

    // Undo brings it all back, and takes away what was said about the paste
    await undo(page).click();
    await expect(fileName(page)).toHaveText('File: data.csv');
    await expect(inputs(page)).toHaveText(['Staff', 'Beds']);
    for (const [column, use] of [[0, 'input'], [1, 'input'], [2, 'output']] as const) await expect(useAs(page, column)).toHaveValue(use);
    await expect(absoluteBox(page)).toHaveValue('Staff <= 0.5');
    expect(await tableTexts(page)).toEqual(WARDS.trim().split('\n').map((line) => line.split(',')));
    await expect(page.locator('#messages .message')).toHaveCount(0);
    await expect(pasted(page)).toBeEmpty();
    await expect(corner(page)).toBeFocused();
  });

  test('a whole table asks about unsaved edits, and is pasted only if they can go', async ({ page }) => {
    await loadWards(page);
    await cellInput(page, 0, 0).fill('21');
    const asked = answerConfirm(page, false);
    expect(await paste(page, corner(page), 'DMU\tX\nQ\t1\n')).toBe(true);
    await expect.poll(() => asked).toEqual(['The data has changes that are not saved. Discard them?']);
    await expect(cellInput(page, 0, 0)).toHaveValue('21');
    await expect(headerInput(page, 0)).toHaveValue('Staff');
    await expect(pasted(page)).toBeEmpty();
    // a single row of headings is not a whole table
    await paste(page, corner(page), 'Ward\tNurses\n');
    await expect(headerInput(page, 0)).toHaveValue('Nurses');
    await expect(headerInput(page, 1)).toHaveValue('Beds');
    await expect(corner(page)).toHaveValue('Ward');
    expect(asked).toHaveLength(1);
  });

  test('a whole table: a heading that is a number can be used, and a column without one is named', async ({ page }) => {
    await open(page);
    await paste(page, corner(page), 'DMU\t2019\t\nA\t1\t2\nB\t3\t4\n');
    await expect(useAs(page, 0)).toBeEnabled();
    await expect(page.locator('#messages .heading-warning > div')).toHaveText(['Column C has values but no heading. Type a heading to use it.']);
    await undo(page).click();
    await expect(page.locator('#messages .message')).toHaveCount(0);
  });

  test('a block in the middle leaves the rest alone', async ({ page }) => {
    await loadWards(page);
    await paste(page, cellInput(page, 1, 1), '"a ""b"""\t\r\n7\r\n');
    await expect(pasted(page)).toContainText('Pasted 2 rows and 2 columns.');
    await expect(cellInput(page, 1, 1)).toBeFocused();
    expect(await tableTexts(page)).toEqual([['DMU', 'Staff', 'Beds', 'Patients'], ['A', '20', '15', '10'], ['B', '19', 'a "b"', ''], ['C', '25', '7', '16']]);
    await expect(cellInput(page, 1, 1)).toHaveAttribute('aria-invalid', 'true');
    await expect(cellInput(page, 1, 2)).toHaveAttribute('aria-invalid', 'false');
    await expect(fileName(page)).toHaveText('File: data.csv*');
    await undo(page).click();
    await expect(fileName(page)).toHaveText('File: data.csv');
    await expect(cellInput(page, 1, 1)).toHaveValue('13');
    await expect(cellInput(page, 1, 1)).toBeFocused();
  });

  test('a line break in a cell does not split it, and HTML in one is text', async ({ page }) => {
    await open(page);
    await paste(page, nameInput(page, 0), '"Ward\n1"\t1\r\n<b>Ward</b> 2\t2\r\n');
    await expect(nameInput(page, 1)).toHaveValue('<b>Ward</b> 2');
    await expect(cellInput(page, 0, 0)).toHaveValue('1');
    await expect(cellInput(page, 1, 0)).toHaveValue('2');
    await expect(nameInput(page, 2)).toHaveValue('');
    await expect(headerInput(page, 0)).toHaveValue('Category1');
  });

  test('the table grows, and one cell is left to the browser', async ({ page }) => {
    await loadWards(page);
    expect(await paste(page, cellInput(page, 0, 0), '5\r\n')).toBe(false);
    await expect(pasted(page)).toBeEmpty();
    await paste(page, cellInput(page, 2, 2), '1\t2\n3\t4\n');
    await expect(headerInput(page, 3)).toHaveValue('Category4');
    await expect(nameInput(page, 3)).toHaveValue('DMU4');
    await expect(cellInput(page, 3, 3)).toHaveValue('4');
    await undo(page).click();
    await expect(headerInput(page, 3)).toHaveCount(0);
    await expect(nameInput(page, 3)).toHaveCount(0);
  });

  test('one cell with a comma number is read as several are, if it replaces all of a value', async ({ page }) => {
    await loadWards(page);
    const at = cellInput(page, 0, 0);
    const select = (from: number, to: number) => at.evaluate((input, [start, end]) => (input as HTMLInputElement).setSelectionRange(start!, end!), [from, to]);
    await at.focus();
    await select(0, 2);
    expect(await paste(page, at, '1,5\r\n')).toBe(true);
    await expect(at).toHaveValue('1.5');
    await expect(at).toBeFocused();
    await expect(pasted(page)).toContainText('Pasted 1 row and 1 column.');
    await undo(page).click();
    await expect(at).toHaveValue('20');

    // an empty cell has nothing else to replace
    await at.fill('');
    expect(await paste(page, at, '1,234')).toBe(true);
    await dialog(page).getByRole('button', { name: /^Point/ }).click();
    await expect(at).toHaveValue('1234');
    await at.fill('');
    expect(await paste(page, at, '1,234,567.5')).toBe(true);
    await expect(at).toHaveValue('1234567.5');
    await at.fill('');
    expect(await paste(page, at, '0,000')).toBe(true);
    await expect(at).toHaveValue('0');

    // the browser pastes what needs no reading, a part of a cell, names and headings
    await at.fill('');
    for (const text of ['1.5', '1.234', 'a,5', '1,2,3', 'n/a']) expect(await paste(page, at, text)).toBe(false);
    await at.fill('20');
    await select(1, 2);
    expect(await paste(page, at, '1,5')).toBe(false);
    for (const input of [nameInput(page, 0), headerInput(page, 0), corner(page)]) {
      await input.fill('');
      expect(await paste(page, input, '1,5')).toBe(false);
    }
  });

  test('on the second page, it starts at the row shown there and can go past its end', async ({ page }) => {
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile(`DMU,I\n${Array.from({ length: 110 }, (_, i) => `D${i},1`).join('\n')}\n`));
    await page.getByRole('button', { name: 'Next page' }).click();
    await paste(page, cellInput(page, 95, 0), Array.from({ length: 10 }, (_, i) => `${i + 10}\n`).join(''));
    await expect(cellInput(page, 95, 0)).toBeFocused();
    await expect(cellInput(page, 94, 0)).toHaveValue('1');
    await expect(cellInput(page, 99, 0)).toHaveValue('14');
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(cellInput(page, 104, 0)).toHaveValue('19');
    await expect(cellInput(page, 105, 0)).toHaveValue('1');
    // Undo shows the page of the paste again
    await undo(page).click();
    await expect(cellInput(page, 95, 0)).toBeFocused();
    await expect(cellInput(page, 95, 0)).toHaveValue('1');
  });

  test('Undo takes away the ticks for removal that were made after the paste', async ({ page }) => {
    await loadWards(page);
    await page.locator('#modify-table summary').click();
    await paste(page, corner(page), 'DMU\tX\tY\nQ\t1\t2\n');
    await expect(headerInput(page, 0)).toHaveValue('X');
    const columnB = page.locator('input[data-kind="select-column"][data-column="0"]');
    await columnB.check();
    await undo(page).click();
    await expect(headerInput(page, 0)).toHaveValue('Staff');
    await expect(columnB).not.toBeChecked();
    await page.getByRole('button', { name: 'Remove selected columns' }).click();
    await expect(headerInput(page, 0)).toHaveValue('Staff');
  });

  test('Undo after a paste over a chosen heading restores the choice and its restriction', async ({ page }) => {
    await loadWards(page);
    await useAs(page, 0).selectOption('Input');
    await useAs(page, 1).selectOption('Input');
    await useAs(page, 2).selectOption('Output');
    await page.getByRole('tab', { name: 'Weights editor' }).click();
    await absoluteBox(page).fill('Staff <= 0.5\nNurses <= 1');
    await page.getByRole('button', { name: 'Validate weight restrictions' }).click();
    const errors = page.locator('#weights-ABS_WEIGHT_RESTRICTIONS-errors li');
    await expect(errors).toHaveText(['Line 2: There is no column called Nurses.']);
    await paste(page, headerInput(page, 0), 'Nurses\tStaff\n1\t2\n');
    await expect(inputs(page)).toHaveText(['Nurses', 'Staff']);
    await undo(page).click();
    await expect(inputs(page)).toHaveText(['Staff', 'Beds']);
    await expect(absoluteBox(page)).toHaveValue('Staff <= 0.5\nNurses <= 1');
    await expect(errors).toHaveText(['Line 2: There is no column called Nurses.']);
    await expect(page.locator('#weights-warning')).toHaveText(NOTICE);
    await expect(page.locator('#messages .message')).toHaveCount(0);
    await expect(useAs(page, 0)).toHaveValue('input');
    // the names still follow the headings
    await headerInput(page, 0).fill('Workers');
    await expect(inputs(page)).toHaveText(['Workers', 'Beds']);
    await expect(absoluteBox(page)).toHaveValue('Workers <= 0.5\nNurses <= 1');
  });

  test('Undo stays after a run and brings back the notice about the results as it was', async ({ page }) => {
    await loadWards(page);
    await useAs(page, 0).selectOption('Input');
    await useAs(page, 2).selectOption('Output');
    await runAndWait(page);
    const notice = page.locator('#solution-notice');
    await expect(notice).toBeEmpty();
    await page.getByRole('tab', { name: 'Data', exact: true }).click();
    await paste(page, cellInput(page, 0, 0), '30\n31\n');
    await expect(notice).toContainText('You changed the data');
    await undo(page).click();
    await expect(notice).toBeEmpty();
    await paste(page, cellInput(page, 0, 0), '30\n31\n');
    await runAndWait(page);
    await expect(notice).toBeEmpty();
    await page.getByRole('tab', { name: 'Data', exact: true }).click();
    await undo(page).click();
    await expect(notice).toContainText('You changed the data');
    await expect(cellInput(page, 0, 0)).toHaveValue('20');
  });

  const changes: Record<string, (page: Page) => Promise<unknown>> = {
    'a cell': (page) => cellInput(page, 2, 2).fill('9'),
    'a name': (page) => nameInput(page, 2).fill('Z'),
    'the heading of the names': (page) => corner(page).fill('Ward'),
    'a choice': (page) => useAs(page, 0).selectOption('Input'),
    'an option': (page) => page.locator('input[name="rts"][value="CRS"]').check(),
    'a restriction': async (page) => {
      await page.getByRole('tab', { name: 'Weights editor' }).click();
      await absoluteBox(page).fill('x');
    },
    'a row added': async (page) => {
      await page.locator('#modify-table summary').click();
      await page.getByRole('button', { name: 'Add rows' }).click();
    },
    'a column added': async (page) => {
      await page.locator('#modify-table summary').click();
      await page.getByRole('button', { name: 'Add columns' }).click();
    },
    'the data saved': async (page) => {
      const downloading = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Save data', exact: true }).click();
      await downloading;
    },
    'an example loaded': async (page) => {
      answerConfirm(page, true);
      await chooseExample(page, 'page181');
    },
  };
  for (const [what, change] of Object.entries(changes)) {
    test(`Undo goes after a change: ${what}`, async ({ page }) => {
      await loadWards(page);
      await paste(page, cellInput(page, 0, 0), '1\n2\n');
      await expect(undo(page)).toBeVisible();
      await change(page);
      await expect(pasted(page)).toBeEmpty();
    });
  }

  test('the decimal mark is asked only if a comma leaves it open, and Cancel pastes nothing', async ({ page }) => {
    await loadWards(page);
    await paste(page, cellInput(page, 0, 0), '1.234\n987\n');
    await expect(cellInput(page, 0, 0)).toHaveValue('1.234');
    await expect(pasted(page)).toContainText('Pasted 2 rows and 1 column.');

    await paste(page, cellInput(page, 0, 0), '1,234\t5\n');
    await expect(dialog(page)).toContainText('In the pasted cells, is 1,234 one thousand two hundred and thirty-four, or a little more than one?');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(cellInput(page, 0, 0)).toHaveValue('1.234');
    await expect(cellInput(page, 0, 0)).toBeFocused();
    // nothing changed, so the earlier paste can still be undone
    await expect(undo(page)).toBeVisible();

    await paste(page, cellInput(page, 0, 0), '1,234\t5\n');
    await dialog(page).getByRole('button', { name: 'Point is the decimal mark: 1,234 is read as 1234' }).click();
    await expect(cellInput(page, 0, 0)).toHaveValue('1234');
    await expect(pasted(page)).toContainText('Pasted 1 row and 2 columns.');

    await paste(page, cellInput(page, 0, 0), '2,5\n12.34\n');
    await expect(dialog(page)).toContainText('The pasted cells write numbers in two ways. Which is their decimal mark?');
    await dialog(page).getByRole('button', { name: /^Comma/ }).click();
    await expect(cellInput(page, 0, 0)).toHaveValue('2.5');
    await expect(cellInput(page, 1, 0)).toHaveValue('12.34?');
    // a clear mark is not asked about, and a name with a comma is not a value
    await paste(page, nameInput(page, 0), '1,234\t1,234.5\n');
    await expect(nameInput(page, 0)).toHaveValue('1,234');
    await expect(cellInput(page, 0, 0)).toHaveValue('1234.5');
  });

  test('the decimal mark of a whole table: Cancel keeps the data', async ({ page }) => {
    await loadWards(page);
    await paste(page, corner(page), 'DMU\tX\nQ\t1,234\n');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(fileName(page)).toHaveText('File: data.csv');
    await expect(headerInput(page, 0)).toHaveValue('Staff');
    await expect(pasted(page)).toBeEmpty();
    await paste(page, corner(page), 'DMU\tX\nQ\t1,234\n');
    await dialog(page).getByRole('button', { name: /^Comma/ }).click();
    await expect(cellInput(page, 0, 0)).toHaveValue('1.234');
    await expect(fileName(page)).toHaveText('File: none (not saved)');
  });

  test('a file chosen while the question is open takes its place, and nothing is pasted', async ({ page }) => {
    await loadWards(page);
    const file = (name: string, text: string) => ({ ...csvFile(text), name });
    await paste(page, cellInput(page, 0, 0), '1,234\t5\n');
    await expect(dialog(page)).toContainText('In the pasted cells');
    // it asks for its own decimal mark in the same dialog
    await page.locator('#data-file').setInputFiles(file('semi.csv', 'DMU;F\nA;5.678\n'));
    await expect(dialog(page)).toContainText('In this file, is 5.678');
    await dialog(page).getByRole('button', { name: /^Point/ }).click();
    await expect(fileName(page)).toHaveText('File: semi.csv');
    await expect(dialog(page)).toBeHidden();
    await expect(cellInput(page, 0, 0)).toHaveValue('5.678');

    for (const at of [cellInput(page, 0, 0), corner(page)]) {
      await paste(page, at, 'DMU\tX\nQ\t1,234\n');
      await expect(dialog(page)).toContainText('In the pasted cells');
      await page.locator('#data-file').setInputFiles(csvFile(WARDS));
      await expect(fileName(page)).toHaveText('File: data.csv');
      await expect(dialog(page)).toBeHidden();
      await expect(pasted(page)).toBeEmpty();
      await expect(cellInput(page, 0, 0)).toHaveValue('20');
      await page.locator('#data-file').setInputFiles(file('other.csv', 'DMU,F\nA,1\n'));
      await expect(fileName(page)).toHaveText('File: other.csv');
    }
  });

  test('a pasted table takes the place of a file that is still being loaded', async ({ page }) => {
    await open(page);
    await page.locator('#data-file').setInputFiles({ ...csvFile('Survey 2019,,\nDMU,V,W\nT,1,2\n'), name: 'titled.csv' });
    await expect(page.locator('#title-question')).toContainText('Survey 2019');
    await paste(page, corner(page), WARDS_COPIED);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(headerInput(page, 0)).toHaveValue('Staff');
    await expect(page.locator('#status')).toHaveText('Pasted a table: 3 DMUs.');
    await expect(fileName(page)).toHaveText('File: none (not saved)');
  });

  test('a paste at a heading from a later page shows the first page, where its values are', async ({ page }) => {
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile(`DMU,I,O\n${Array.from({ length: 110 }, (_, i) => `D${i},1,2`).join('\n')}\n`));
    const shown = page.locator('#data-page');
    await page.getByRole('button', { name: 'Next page' }).click();
    // headings alone change no row
    await paste(page, headerInput(page, 0), 'X\tY\n');
    await expect(headerInput(page, 1)).toHaveValue('Y');
    await expect(shown).toHaveValue('2');
    await paste(page, headerInput(page, 0), 'Z\n7\n8\n');
    await expect(shown).toHaveValue('1');
    await expect(cellInput(page, 0, 0)).toHaveValue('7');
    await expect(headerInput(page, 0)).toBeFocused();
    await undo(page).click();
    await expect(shown).toHaveValue('2');
    await expect(headerInput(page, 0)).toHaveValue('X');
  });

  test('a title above the headings of a whole table asks, before the decimal mark, and Cancel pastes nothing', async ({ page }) => {
    const title = page.getByRole('dialog', { name: 'Title above the headings' });
    const TITLED = 'Survey 2019\r\nDMU\tStaff\tOut\r\nA\t1\t2\r\n';
    await loadWards(page);
    await useAs(page, 0).selectOption('Input');
    await paste(page, corner(page), TITLED);
    await expect(title).toContainText('Row 1 of the pasted cells looks like a title: Survey 2019. Use row 2 as the headings? Row 2 has: DMU, Staff, Out.');
    await title.getByRole('button', { name: 'Cancel' }).click();
    await expect(title).toBeHidden();
    await expect(fileName(page)).toHaveText('File: data.csv');
    await expect(headerInput(page, 1)).toHaveValue('Beds');
    await expect(pasted(page)).toBeEmpty();

    await paste(page, corner(page), TITLED);
    await title.getByRole('button', { name: 'Yes' }).click();
    await expect(pasted(page)).toContainText('Pasted 2 rows and 3 columns.');
    await expect(inputs(page)).toHaveText(['Staff']);
    await expect(useAs(page, 0)).toHaveValue('input');
    expect(await tableTexts(page)).toEqual([['DMU', 'Staff', 'Out'], ['A', '1', '2']]);
    const leftOut = 'Warning: Row 1 of the pasted cells, above the headings, was left out. Saved data will not include it.×';
    await expect(page.locator('#messages .message')).toHaveText(['Note: Kept your choices for Staff.×', leftOut]);
    await undo(page).click();
    await expect(page.locator('#messages .message')).toHaveCount(0);
    await expect(headerInput(page, 1)).toHaveValue('Beds');

    // as Excel copies it, with the blank cells beside the title, and a value to ask about
    await paste(page, corner(page), 'Survey 2019\t\t\r\n\t\t\r\nDMU\tStaff\tOut\r\nA\t1,234\t2\r\n');
    await title.getByRole('button', { name: 'Yes' }).click();
    await expect(title).toBeHidden();
    await expect(dialog(page)).toContainText('In the pasted cells, is 1,234');
    await dialog(page).getByRole('button', { name: /^Point/ }).click();
    await expect(cellInput(page, 0, 0)).toHaveValue('1234');
    await expect(page.locator('#messages')).toContainText('Rows 1 to 2 of the pasted cells, above the headings, were left out.');
  });

  test('a title above headings alone: Yes pastes the headings and keeps the data, as without the title', async ({ page }) => {
    const title = page.locator('#title-dialog');
    const asked = answerConfirm(page, false);
    await loadWards(page);
    await useAs(page, 0).selectOption('Input');
    await cellInput(page, 0, 0).fill('21');
    await paste(page, corner(page), 'Survey 2019\t\t\r\nUnit\tNurses\tRooms\r\n');
    await title.getByRole('button', { name: 'Yes' }).click();
    await expect(pasted(page)).toContainText('Pasted 1 row and 3 columns.');
    expect(await tableTexts(page)).toEqual([['Unit', 'Nurses', 'Rooms', 'Patients'], ['A', '21', '15', '10'], ['B', '19', '13', '15'], ['C', '25', '16', '16']]);
    await expect(inputs(page)).toHaveText(['Nurses']);
    await expect(fileName(page)).toHaveText('File: data.csv*');
    await expect(page.locator('#messages .message')).toHaveText(['Warning: Row 1 of the pasted cells, above the headings, was left out. Saved data will not include it.×']);
    // no data goes, so there is nothing to ask
    expect(asked).toEqual([]);
    await undo(page).click();
    expect((await tableTexts(page))[0]).toEqual(['DMU', 'Staff', 'Beds', 'Patients']);
    await expect(page.locator('#messages .message')).toHaveCount(0);

    // No makes it a table of its own, which would replace the edited data
    await paste(page, corner(page), 'Survey 2019\t\t\r\nUnit\tNurses\tRooms\r\n');
    await title.getByRole('button', { name: 'No' }).click();
    await expect.poll(() => asked).toEqual(['The data has changes that are not saved. Discard them?']);
    await expect(pasted(page)).toBeEmpty();
    await expect(cellInput(page, 0, 0)).toHaveValue('21');
    await expect(page.locator('#status')).toHaveText('Ready.');
  });

  for (const answer of ['Yes', 'Cancel']) {
    test(`a title above headings alone during a run leaves the progress in the run bar (${answer})`, async ({ page }) => {
      await open(page);
      await startLongRun(page);
      await page.evaluate(() => {
        const texts: string[] = [];
        Object.assign(window, { texts });
        const bar = document.getElementById('status')!;
        new MutationObserver((changes) => {
          for (const change of changes) for (const node of change.addedNodes) texts.push(node.textContent!);
        }).observe(bar, { childList: true });
      });
      await paste(page, corner(page), 'Survey 2019\t\t\r\nUnit\tNurses\tRooms\r\n');
      await page.locator('#title-dialog').getByRole('button', { name: answer }).click();
      await expect(page.locator('#title-dialog')).toBeHidden();
      if (answer === 'Yes') await expect(pasted(page)).toContainText('Pasted 1 row and 3 columns.');
      // the page gets the answer a little after the dialog is hidden
      await page.waitForTimeout(100);
      await expect(page.locator('#cancel')).toBeEnabled();
      expect(await page.evaluate(() => (window as unknown as { texts: string[] }).texts)).not.toContain('Ready.');
    });
  }

  test('blank rows at the top of a whole table are left out, as in a file', async ({ page }) => {
    const title = page.locator('#title-dialog');
    await loadWards(page);
    await useAs(page, 0).selectOption('Input');
    // as Excel copies empty cells, and a line without any, and a cell with a space
    await paste(page, corner(page), `\t\t\t\r\n\r\n \t\t\t\r\n${WARDS_COPIED}`);
    await expect(pasted(page)).toContainText('Pasted 4 rows and 4 columns.');
    const fromPaste = await tableTexts(page);
    expect(fromPaste).toEqual(WARDS.trim().split('\n').map((line) => line.split(',')));
    await expect(inputs(page)).toHaveText(['Staff']);
    await expect(page.locator('#messages .message')).toHaveText(['Note: Kept your choices for Staff.×']);
    await undo(page).click();
    await expect(fileName(page)).toHaveText('File: data.csv');
    // the same cells in a file
    await page.locator('#data-file').setInputFiles({ ...csvFile(`,,,\n\n ,,,\n${WARDS}`), name: 'blank.csv' });
    await expect(fileName(page)).toHaveText('File: blank.csv');
    expect(await tableTexts(page)).toEqual(fromPaste);

    // the rows keep their numbers in the question about a title
    const titled = '\t\t\r\nSurvey 2019\t\t\r\nDMU\tStaff\tOut\r\nA\t1\t2\r\n';
    await paste(page, corner(page), titled);
    await expect(title).toContainText('Row 2 of the pasted cells looks like a title: Survey 2019. Use row 3 as the headings?');
    await title.getByRole('button', { name: 'Yes' }).click();
    await expect(pasted(page)).toContainText('Pasted 2 rows and 3 columns.');
    expect(await tableTexts(page)).toEqual([['DMU', 'Staff', 'Out'], ['A', '1', '2']]);
    await undo(page).click();
    await paste(page, corner(page), titled);
    await title.getByRole('button', { name: 'No' }).click();
    await expect(pasted(page)).toContainText('Pasted 3 rows and 3 columns.');
    expect(await tableTexts(page)).toEqual([['Survey 2019', '', ''], ['DMU', 'Staff', 'Out'], ['A', '1', '2']]);
  });

  test('blank rows above headings alone are left out too, and the data stays', async ({ page }) => {
    await loadWards(page);
    await cellInput(page, 0, 0).fill('21');
    const asked = answerConfirm(page, false);
    await paste(page, corner(page), '\t\t\r\nUnit\tNurses\tRooms\r\n');
    await expect(pasted(page)).toContainText('Pasted 1 row and 3 columns.');
    expect(await tableTexts(page)).toEqual([['Unit', 'Nurses', 'Rooms', 'Patients'], ['A', '21', '15', '10'], ['B', '19', '13', '15'], ['C', '25', '16', '16']]);
    expect(asked).toEqual([]);
  });

  test('blank rows at the top of other pasted cells empty the cells below them', async ({ page }) => {
    await loadWards(page);
    await paste(page, cellInput(page, 0, 0), '\t\r\n7\t8\r\n');
    await expect(pasted(page)).toContainText('Pasted 2 rows and 2 columns.');
    expect((await tableTexts(page)).slice(1, 3)).toEqual([['A', '', '', '10'], ['B', '7', '8', '15']]);
  });

  test('No to the question about a title uses its row as the headings', async ({ page }) => {
    await open(page);
    await paste(page, corner(page), 'Survey 2019\nDMU\tStaff\tOut\nA\t1\t2\n');
    await page.locator('#title-dialog').getByRole('button', { name: 'No' }).click();
    await expect(pasted(page)).toContainText('Pasted 3 rows and 3 columns.');
    expect(await tableTexts(page)).toEqual([['Survey 2019', '', ''], ['DMU', 'Staff', 'Out'], ['A', '1', '2']]);
    await expect(page.locator('#messages .heading-warning > div')).toHaveCount(2);
  });

  test('Undo brings back the warning about the saved parameters file', async ({ page }) => {
    await loadWards(page);
    await page.getByRole('tab', { name: 'Weights editor' }).click();
    await absoluteBox(page).fill('Nurses <= 1');
    await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
    const save = async () => {
      const downloading = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Save parameters' }).click();
      await downloading;
    };
    await save();
    const warning = page.locator('#messages .message', { hasText: 'Nurses' });
    await expect(warning).toHaveCount(1);
    const text = (await warning.textContent())!;
    await paste(page, corner(page), 'DMU\tX\nQ\t1\n');
    await expect(warning).toHaveCount(0);
    await undo(page).click();
    await expect(warning).toHaveText([text]);
    // the next save still replaces it
    await save();
    await expect(warning).toHaveCount(1);

    // a file saved after the paste has no such restriction
    await paste(page, corner(page), 'DMU\tX\nQ\t1\n');
    await save();
    await undo(page).click();
    await expect(page.locator('#messages .message')).toHaveCount(0);
  });

  test('5,000 rows and 10 columns', async ({ page }) => {
    await open(page);
    const rows = Array.from({ length: 5000 }, (_, r) => [`D${r}`, ...Array.from({ length: 10 }, (_, c) => r + c + 1)].join('\t'));
    await paste(page, corner(page), `DMU\t${Array.from({ length: 10 }, (_, c) => `C${c}`).join('\t')}\n${rows.join('\n')}\n`);
    await expect(pasted(page)).toContainText('Pasted 5001 rows and 11 columns.');
    await expect(page.locator('#data-pager')).toContainText('5000 rows');
    await paste(page, cellInput(page, 0, 0), rows.map((row) => row.split('\t').slice(1).join('\t')).join('\n'));
    await expect(pasted(page)).toContainText('Pasted 5000 rows and 10 columns.');
    await undo(page).click();
    await expect(page.locator('#data-pager')).toContainText('5000 rows');
  });
});

test.describe('copying to Excel', () => {
  const copyButton = (page: Page) => page.getByRole('button', { name: 'Copy table' });
  const status = (page: Page) => page.locator('#status');
  const REFUSED = "Error: The browser didn't allow copying. Use";

  /**
   * Opens the page with a clipboard of its own, so that a test leaves the
   * user's alone. What was copied is in window.copied; 'refuse' and 'missing'
   * are a browser that doesn't allow it, and a page without https.
   */
  async function openWithClipboard(page: Page, clipboard: 'write' | 'refuse' | 'missing' = 'write'): Promise<void> {
    await page.addInitScript((kind) => {
      const copied: string[] = [];
      const statuses: string[] = [];
      const writeText = async (text: string) => {
        statuses.push(document.getElementById('status')!.textContent!);
        if (kind === 'refuse' || 'refuseNext' in window) throw new DOMException('Not allowed', 'NotAllowedError');
        copied.push(text);
      };
      Object.assign(window, { copied, statuses });
      Object.defineProperty(navigator, 'clipboard', { value: kind === 'missing' ? undefined : { writeText } });
    }, clipboard);
    await open(page);
  }

  const copiedTexts = (page: Page) => page.evaluate(() => (window as unknown as { copied: string[] }).copied);
  /** The rows of the last text that was copied; no cell in these tests has a tab or a line break. */
  async function copiedRows(page: Page): Promise<string[][]> {
    const text = (await copiedTexts(page)).at(-1)!;
    expect(text.endsWith('\r\n')).toBe(true);
    return text.slice(0, -2).split('\r\n').map((row) => row.split('\t'));
  }

  test('the data with its headings, and Undo of a paste stays', async ({ page }) => {
    await openWithClipboard(page);
    await page.locator('#data-file').setInputFiles(csvFile('DMU,Staff,Out\n=1+1,0.1234567890123,2\n001,,4\n'));
    await expect(status(page)).toHaveText('Loaded data.csv: 2 DMUs.');
    await copyButton(page).click();
    await expect(status(page)).toHaveText('Copied 2 rows. Paste them into Excel.');
    expect(await copiedTexts(page)).toEqual(["DMU\tStaff\tOut\r\n'=1+1\t0.1234567890123\t2\r\n001\t\t4\r\n"]);
    await expect(page.locator('#data-file-name')).toHaveText('File: data.csv');

    await cellInput(page, 0, 0).focus();
    await cellInput(page, 0, 0).evaluate((element) => {
      const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { getData: () => '7\n8\n' } });
      element.dispatchEvent(event);
    });
    await expect(page.locator('#paste-message')).toContainText('Pasted 2 rows');
    await copyButton(page).click();
    await expect.poll(() => copiedTexts(page)).toHaveLength(2);
    expect(await copiedRows(page)).toEqual([['DMU', 'Staff', 'Out'], ["'=1+1", '7', '2'], ['001', '8', '4']]);
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  });

  test('a second copy is announced again, and a refused one takes away that the first was copied', async ({ page }) => {
    await openWithClipboard(page);
    await page.locator('#data-file').setInputFiles(csvFile('DMU,I\nA,1\nB,2\n'));
    await expect(status(page)).toHaveText('Loaded data.csv: 2 DMUs.');
    for (let i = 1; i <= 2; i++) {
      await copyButton(page).click();
      await expect.poll(async () => (await copiedTexts(page)).length).toBe(i);
      await expect(status(page)).toHaveText('Copied 2 rows. Paste them into Excel.');
    }
    // the text goes before it comes again: a screen reader reads only what changes
    expect(await page.evaluate(() => (window as unknown as { statuses: string[] }).statuses)).toEqual(['Loaded data.csv: 2 DMUs.', '']);
    await page.evaluate(() => Object.assign(window, { refuseNext: true }));
    await copyButton(page).click();
    await expect(page.locator('#messages .message')).toHaveText([`${REFUSED} Save data instead.×`]);
    await expect(status(page)).toBeEmpty();
  });

  test('a table without rows is not copied, and one row is', async ({ page }) => {
    await openWithClipboard(page);
    await copyButton(page).click();
    await expect(status(page)).toHaveText('There are no rows to copy.');
    expect(await copiedTexts(page)).toEqual([]);
    await page.locator('#data-file').setInputFiles(csvFile('DMU,I\nA,1\n'));
    await expect(status(page)).toHaveText('Loaded data.csv: 1 DMUs.');
    await copyButton(page).click();
    await expect(status(page)).toHaveText('Copied 1 row. Paste it into Excel.');
  });

  test('the open table of results, for the chosen model, with exact numbers', async ({ page }) => {
    await openWithClipboard(page);
    await page.getByRole('tab', { name: 'Solution' }).click();
    await expect(copyButton(page)).toBeDisabled();
    await page.locator('#tab-data').click();
    await chooseExample(page, 'page181');
    await expect(status(page)).toHaveText(/^Loaded the example/);
    await page.locator('input[name="rts"][value="CRS"]').check();
    await page.locator('input[name="rts"][value="VRS"]').check();
    await runAndWait(page);

    await copyButton(page).click();
    await expect(status(page)).toHaveText('Copied 14 rows. Paste them into Excel.');
    const scores = await copiedRows(page);
    expect(scores.slice(0, 2)).toEqual([['', 'Input orientation', '', ''], ['DMU', 'CRS', 'VRS', 'Returns to scale']]);
    expect(scores).toHaveLength(16);
    const h1 = scores.find(([name]) => name === 'H1')!;
    expect(Number(h1[1]).toFixed(6)).toBe('0.954560');
    expect(h1[1]!.length).toBeGreaterThan(12);

    // the model chosen on the tab, then the tab left and opened again
    await page.getByRole('tab', { name: 'Targets', exact: true }).click();
    const panel = page.locator('#solution-view [role="tabpanel"]:visible');
    const shownCells = () => panel.locator('tbody tr').first().locator('th, td').allTextContents();
    const copied: string[] = [];
    for (const model of ['Input orientation, CRS', 'Input orientation, VRS']) {
      await panel.getByRole('radio', { name: model }).check();
      const shown = await shownCells();
      await copyButton(page).click();
      await expect.poll(async () => (await copiedTexts(page)).length).toBe(copied.length + 2);
      copied.push((await copiedTexts(page)).at(-1)!);
      const first = (await copiedRows(page))[1]!;
      expect(first.map((text, c) => (c && text && !Number.isNaN(Number(text)) ? Number(text).toFixed(6) : text))).toEqual(shown);
    }
    expect(copied[0]).not.toBe(copied[1]);
    await page.getByRole('tab', { name: 'Efficiency', exact: true }).click();
    await copyButton(page).click();
    await expect.poll(async () => (await copiedTexts(page)).length).toBe(4);
    expect(await copiedRows(page)).toEqual(scores);

    // the date and the calculation time are not part of the table
    await page.locator('#solution-view').getByRole('tab', { name: 'Parameters', exact: true }).click();
    await expect(panel.locator('.sheet-note')).toHaveCount(2);
    await copyButton(page).click();
    await expect.poll(async () => (await copiedTexts(page)).length).toBe(5);
    expect((await copiedRows(page))[0]).toEqual(await panel.locator('thead th').allTextContents());
  });

  test('every row of 1000 DMUs, from any page', async ({ page }) => {
    await openWithClipboard(page);
    await chooseExample(page, 'book1');
    await expect(status(page)).toHaveText(/^Loaded the example Book1/);
    await copyButton(page).click();
    await expect(status(page)).toHaveText('Copied 1000 rows. Paste them into Excel.');
    expect(await copiedRows(page)).toHaveLength(1001);
    await runAndWait(page);
    await page.getByRole('button', { name: 'Next page' }).click();
    await copyButton(page).click();
    await expect(status(page)).toHaveText('Copied 1000 rows. Paste them into Excel.');
    const rows = await copiedRows(page);
    expect(rows).toHaveLength(1002);
    expect(new Set(rows.slice(2).map(([name]) => name)).size).toBe(1000);
  });

  for (const clipboard of ['refuse', 'missing'] as const) {
    test(`a browser that doesn't copy is reported (${clipboard})`, async ({ page }) => {
      await openWithClipboard(page, clipboard);
      await page.locator('#data-file').setInputFiles(csvFile('DMU,I,O\nA,1,2\nB,2,3\n'));
      await expect(status(page)).toHaveText('Loaded data.csv: 2 DMUs.');
      const message = page.locator('#messages .message');
      // said once, also after a second try
      for (let i = 0; i < 2; i++) {
        await copyButton(page).click();
        await expect(message).toHaveText([`${REFUSED} Save data instead.×`]);
      }
      await useAs(page, 0).selectOption('Input');
      await useAs(page, 1).selectOption('Output');
      await runAndWait(page);
      await copyButton(page).click();
      await expect(message).toHaveText([`${REFUSED} Save solution instead.×`]);
      await expect(message).toHaveAttribute('role', 'alert');
    });
  }

  test('a copy during a run is confirmed, though the run bar shows the progress', async ({ page }) => {
    await openWithClipboard(page);
    await startLongRun(page);
    await copyButton(page).click();
    await expect(page.locator('#messages .message')).toHaveText(['Note: Copied 1000 rows. Paste them into Excel.×']);
    await page.locator('summary', { hasText: 'Add or remove rows and columns' }).click();
    page.once('dialog', (question) => void question.accept());
    await page.getByRole('button', { name: 'Clear all' }).click();
    await copyButton(page).click();
    await expect(page.locator('#messages .message')).toHaveText(['Note: There are no rows to copy.×']);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(status(page)).toHaveText('Cancelled.');
  });
});

test.describe('Enter in the last row', () => {
  const row = (page: Page, r: number) => page.locator(`tbody input[data-kind="cell"][data-row="${r}"][data-column="1"]`);

  test('adds a row and moves to it, and Arrow Down does not', async ({ page }) => {
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile('DMU,I,O\nA,1,2\nB,3,4\n'));
    await expect(row(page, 1)).toHaveValue('4');
    await row(page, 1).press('ArrowDown');
    await expect(row(page, 2)).toHaveCount(0);
    await row(page, 1).press('Shift+Enter');
    await expect(row(page, 0)).toBeFocused();
    await row(page, 0).press('Enter');
    await expect(row(page, 1)).toBeFocused();
    await expect(row(page, 2)).toHaveCount(0);
    await row(page, 1).press('Enter');
    await expect(row(page, 2)).toBeFocused();
    await page.keyboard.type('7');
    await expect(row(page, 2)).toHaveValue('7');
    await expect(row(page, 1)).toHaveValue('4');
    await expect(page.locator('input[data-kind="name"][data-row="2"]')).toHaveValue('DMU3');
    // in the headings it adds nothing
    await page.locator('input[data-kind="header"][data-column="1"]').press('Enter');
    await expect(row(page, 3)).toHaveCount(0);
  });

  test('held down, it stops at the last row, and adds no more than one', async ({ page }) => {
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile('DMU,I,O\nA,1,2\nB,3,4\n'));
    await row(page, 0).focus();
    // a key pressed again before it is released repeats
    for (let i = 0; i < 4; i++) await page.keyboard.down('Enter');
    await expect(row(page, 1)).toBeFocused();
    await expect(row(page, 2)).toHaveCount(0);
    await page.keyboard.up('Enter');
    for (let i = 0; i < 4; i++) await page.keyboard.down('Enter');
    await expect(row(page, 2)).toBeFocused();
    await expect(row(page, 3)).toHaveCount(0);
  });

  test('goes to a new page if this one is full', async ({ page }) => {
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile(`DMU,I,O\n${Array.from({ length: 50 }, (_, i) => `D${i},1,2`).join('\n')}\n`));
    await row(page, 49).press('Enter');
    await expect(row(page, 50)).toBeFocused();
    await expect(page.locator('#data-page')).toHaveValue('2');
  });
});

test.describe('leaving the page', () => {
  const DATA = 'DMU,Staff,Beds,Patients\nA,20,15,10\nB,19,13,15\nC,25,16,16\n';
  // the same headings, another value
  const CORRECTED = 'DMU,Staff,Beds,Patients\nA,22,15,10\nB,19,13,15\nC,25,16,16\n';
  const COPIED = DATA.replaceAll(',', '\t');
  const OTHER = 'DMU,X,Y\nQ,1,2\nR,2,2\n';
  const CHOICES = '<INPUT_CATEGORIES> {Staff}\n<OUTPUT_CATEGORIES> {Patients}\n';
  const OPTIONS = { name: 'options.txt', mimeType: 'text/plain', buffer: Buffer.from('<RETURN_TO_SCALE> {CRS}\n<DEA_FORM> {env}\n<ORIENTATION> {output}\n') };

  /** Whether the page asks the browser to warn before it is left. */
  const warns = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

  /** So that the status of an earlier load is not taken for that of the next one. */
  const clearStatus = (page: Page) => page.locator('#status').evaluate((status) => void (status.textContent = ''));

  async function load(page: Page, data: string): Promise<void> {
    await clearStatus(page);
    await page.locator('#data-file').setInputFiles(csvFile(data));
    await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
  }

  async function choose(page: Page): Promise<void> {
    await roleList(page, 'Staff').selectOption('Input');
    await roleList(page, 'Patients').selectOption('Output');
  }

  async function loadExample(page: Page): Promise<void> {
    await clearStatus(page);
    await chooseExample(page, 'page181');
    await expect(page.locator('#status')).toHaveText(/^Loaded the example/);
  }

  async function loadParametersFile(page: Page, files: Parameters<Locator['setInputFiles']>[0], name = 'params.txt'): Promise<void> {
    await clearStatus(page);
    await page.locator('#params-file').setInputFiles(files);
    await expect(page.locator('#status')).toHaveText(`Loaded parameters from ${name}.`);
  }

  async function typeRestriction(page: Page, text: string): Promise<void> {
    await page.locator('#tab-weights').click();
    await absoluteBox(page).fill(text);
    await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
  }

  async function pasteTable(page: Page, text: string): Promise<void> {
    await paste(page, page.locator('#dmu-header'), text);
    await expect(page.locator('#paste-message')).toContainText('Pasted');
  }

  async function clearAll(page: Page): Promise<void> {
    await page.locator('#modify-table').evaluate((menu) => void ((menu as HTMLDetailsElement).open = true));
    await page.getByRole('button', { name: 'Clear all' }).click();
  }

  async function saveData(page: Page): Promise<void> {
    const downloading = page.waitForEvent('download');
    await page.locator('#data-save-as').click();
    await page.locator('#save-dialog').getByRole('button', { name: 'Save', exact: true }).click();
    await downloading;
  }

  test('no warning on a page that is untouched, or has only loaded a file or an example', async ({ page }) => {
    await open(page);
    expect(await warns(page)).toBe(false);
    await load(page, DATA);
    expect(await warns(page)).toBe(false);
    await loadExample(page);
    expect(await warns(page)).toBe(false);
  });

  test('a choice is warned about until it is undone, and the browser asks', async ({ page }) => {
    await open(page);
    await load(page, DATA);
    await roleList(page, 'Staff').selectOption('Input');
    expect(await warns(page)).toBe(true);
    await roleList(page, 'Staff').selectOption('Not used');
    expect(await warns(page)).toBe(false);

    await roleList(page, 'Staff').selectOption('Input');
    const asked = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    const dialog = await asked;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.accept();
  });

  test('an option, and a restriction typed without validating, are warned about until the parameters are saved', async ({ page }) => {
    await open(page);
    await page.locator('input[name="rts"][value="CRS"]').check();
    expect(await warns(page)).toBe(true);
    await saveParameters(page);
    expect(await warns(page)).toBe(false);

    await typeRestriction(page, 'I1 <= 5');
    expect(await warns(page)).toBe(true);
    // validating is not saving
    await page.locator('#tab-weights').click();
    await validate(page);
    expect(await warns(page)).toBe(true);
    await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
    await saveParameters(page);
    expect(await warns(page)).toBe(false);
    await typeRestriction(page, 'I1 <= 6');
    expect(await warns(page)).toBe(true);
  });

  test('saving the solution is not saving the parameters', async ({ page }) => {
    await open(page);
    await load(page, DATA);
    await choose(page);
    await runAndWait(page);
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save solution' }).click();
    await downloading;
    await expect(page.getByRole('tab', { name: 'Solution', exact: true })).toBeVisible();
    expect(await warns(page)).toBe(true);
  });

  test('parameters that the file can\'t hold do not count as saved', async ({ page }) => {
    await open(page);
    await load(page, 'DMU,Doctors}#1,O1\nA,2,1\nB,4,3\n');
    await page.locator('input[name="rts"][value="CRS"]').check();
    await roleList(page, 'Doctors}#1').selectOption('Input');
    await saveParameters(page);
    expect(await warns(page)).toBe(true);
    // the options are in the file, so nothing is left to lose without the choice
    await roleList(page, 'Doctors}#1').selectOption('Not used');
    expect(await warns(page)).toBe(false);
  });

  test('choices that a corrected file keeps are warned about, unless they were saved before', async ({ page }) => {
    await open(page);
    await load(page, DATA);
    await choose(page);
    await load(page, CORRECTED);
    expect(await warns(page)).toBe(true);
    await saveParameters(page);
    expect(await warns(page)).toBe(false);
    // also when a column of theirs is not in the next file
    await load(page, 'DMU,Staff,Beds\nA,1,2\n');
    expect(await warns(page)).toBe(false);
  });

  test('typed restrictions that a corrected file keeps are warned about', async ({ page }) => {
    await open(page);
    await load(page, DATA);
    await choose(page);
    await saveParameters(page);
    await typeRestriction(page, 'Staff <= 5');
    await load(page, CORRECTED);
    expect(await warns(page)).toBe(true);
  });

  test('no warning once a file, an example or Clear all has kept none of the choices', async ({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept());
    await open(page);
    await load(page, DATA);
    await choose(page);
    await typeRestriction(page, 'Staff <= 5');
    await load(page, OTHER);
    expect(await warns(page)).toBe(false);

    await load(page, DATA);
    await choose(page);
    await loadExample(page);
    expect(await warns(page)).toBe(false);

    await roleList(page, 'Doctors').selectOption('Not used');
    expect(await warns(page)).toBe(true);
    await clearAll(page);
    expect(await warns(page)).toBe(false);
  });

  test('an option that was not saved stays warned about after the data is replaced', async ({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept());
    await open(page);
    await page.locator('input[name="rts"][value="CRS"]').check();
    await load(page, DATA);
    expect(await warns(page)).toBe(true);
    await load(page, OTHER);
    expect(await warns(page)).toBe(true);
    await loadExample(page);
    expect(await warns(page)).toBe(true);
    await pasteTable(page, COPIED);
    await saveData(page);
    expect(await warns(page)).toBe(true);
    await clearAll(page);
    expect(await warns(page)).toBe(true);
    // the same options again, or saving them
    await page.locator('input[name="rts"][value="CRS"]').uncheck();
    await page.locator('input[name="rts"][value="VRS"]').check();
    expect(await warns(page)).toBe(false);
    await page.locator('input[name="rts"][value="CRS"]').check();
    await saveParameters(page);
    await load(page, DATA);
    expect(await warns(page)).toBe(false);
  });

  test('choices undone after loading options are not warned about', async ({ page }) => {
    await open(page);
    await load(page, DATA);
    await choose(page);
    await page.getByLabel('Load without data').check();
    await loadParametersFile(page, [OPTIONS], 'options.txt');
    expect(await warns(page)).toBe(true);
    await roleList(page, 'Staff').selectOption('Not used');
    await roleList(page, 'Patients').selectOption('Not used');
    expect(await warns(page)).toBe(false);
  });

  test('an option that was not saved is still warned about when a paste is undone', async ({ page }) => {
    await open(page);
    await load(page, DATA);
    await page.locator('input[name="rts"][value="CRS"]').check();
    await pasteTable(page, COPIED);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect(await warns(page)).toBe(true);
  });

  test('loading parameters with their data gives no warning, also when a column is missing', async ({ page }) => {
    await open(page);
    await load(page, DATA);
    await roleList(page, 'Beds').selectOption('Input');
    await loadParametersFile(page, [paramsFile(CHOICES), csvFile(DATA)]);
    expect(await warns(page)).toBe(false);
    await roleList(page, 'Beds').selectOption('Input');
    expect(await warns(page)).toBe(true);
    // for the data that is on the page
    await loadParametersFile(page, [paramsFile('<INPUT_CATEGORIES> {Staff;Nurses}\n<OUTPUT_CATEGORIES> {Patients}\n<NON_DISCRETIONARY_CATEGORIES> {Nurses}\n<ABS_WEIGHT_RESTRICTIONS> {Nurses <= 1}\n')]);
    expect(await warns(page)).toBe(false);
  });

  test('loading parameters without data keeps the warning of choices that were not saved', async ({ page }) => {
    await open(page);
    await page.getByLabel('Load without data').check();
    await loadParametersFile(page, [OPTIONS], 'options.txt');
    expect(await warns(page)).toBe(false);

    // options that the file replaces are no choice to lose
    await page.locator('input[name="rts"][value="VRS"]').check();
    await loadParametersFile(page, [OPTIONS], 'options.txt');
    expect(await warns(page)).toBe(false);

    await load(page, DATA);
    await choose(page);
    await loadParametersFile(page, [OPTIONS], 'options.txt');
    expect(await warns(page)).toBe(true);
    await saveParameters(page);
    await loadParametersFile(page, [OPTIONS], 'options.txt');
    expect(await warns(page)).toBe(false);
  });

  test('loading parameters without data gives no warning when only options were changed since the choices were saved', async ({ page }) => {
    await open(page);
    await load(page, DATA);
    await choose(page);
    await saveParameters(page);
    await page.locator('input[name="rts"][value="CRS"]').check();
    await page.getByLabel('Load without data').check();
    await loadParametersFile(page, [OPTIONS], 'options.txt');
    expect(await warns(page)).toBe(false);
  });

  test('a restriction typed before loading parameters without data stays warned about', async ({ page }) => {
    await open(page);
    await typeRestriction(page, 'I1 <= 5');
    await page.getByLabel('Load without data').check();
    await loadParametersFile(page, [OPTIONS], 'options.txt');
    expect(await warns(page)).toBe(true);
  });

  test('choices that were not saved stay and are warned about when the data file of loaded parameters is not there', async ({ page }) => {
    await open(page);
    await load(page, DATA);
    await choose(page);
    const other = { ...OPTIONS, buffer: Buffer.from(`<DATA_FILE> {other.csv}\n${OPTIONS.buffer}<MULTIPLIER_MODEL_TOLERANCE> {0}\n<INPUT_CATEGORIES> {Beds}\n`) };
    await loadParametersFile(page, [other], 'options.txt');
    const warning = 'Warning: Cannot load data file: other.csv. Parameters will be loaded without data. To load both, select the parameters file and other.csv together.×';
    await expect(page.locator('#messages .message')).toHaveText([warning]);
    await expect(roleList(page, 'Staff')).toHaveValue('input');
    await expect(roleList(page, 'Beds')).toHaveValue('');
    expect(await warns(page)).toBe(true);
    await saveParameters(page);
    await loadParametersFile(page, [other], 'options.txt');
    expect(await warns(page)).toBe(false);
  });

  test('undoing a pasted table brings back what was saved', async ({ page }) => {
    await open(page);
    await load(page, DATA);
    await choose(page);
    await saveParameters(page);
    await pasteTable(page, OTHER.replaceAll(',', '\t'));
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect(await warns(page)).toBe(false);
  });

  test('a pasted table that keeps unsaved choices is warned about once the data is saved', async ({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept());
    await open(page);
    await load(page, DATA);
    await choose(page);
    await pasteTable(page, COPIED);
    await saveData(page);
    expect(await warns(page)).toBe(true);
    await pasteTable(page, OTHER.replaceAll(',', '\t'));
    await saveData(page);
    expect(await warns(page)).toBe(false);
  });

  test('parameters saved after a paste are still saved when it is undone', async ({ page }) => {
    await open(page);
    await load(page, DATA);
    await choose(page);
    await pasteTable(page, COPIED);
    await saveParameters(page);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect(await warns(page)).toBe(false);
  });
});

test.describe('a parameters file that names no data file', () => {
  const COPIED = 'DMU\tStaff\tBeds\tPatients\nA\t20\t15\t10\nB\t19\t13\t15\nC\t25\t16\t16\n';
  const DATA = COPIED.replaceAll('\t', ',');
  const LINES = '<DATA_FILE> {}\n<INPUT_CATEGORIES> {Staff}\n<OUTPUT_CATEGORIES> {Patients}\n<DEA_FORM> {env}\n<RETURN_TO_SCALE> {CRS}\n<ORIENTATION> {output}\n<MULTIPLIER_MODEL_TOLERANCE> {0}\n<ABS_WEIGHT_RESTRICTIONS> {Staff <= 5}\n';
  const textFile = (lines: string, name = 'params.txt') => ({ name, mimeType: 'text/plain', buffer: Buffer.from(lines) });
  const fileName = (page: Page) => page.locator('#data-file-name');
  const inputs = (page: Page) => page.locator('#input-categories th[scope="row"]');
  const outputs = (page: Page) => page.locator('#output-categories th[scope="row"]');
  const restrictions = (page: Page) => page.locator('#weights-ABS_WEIGHT_RESTRICTIONS');
  const message = (page: Page) => page.locator('#messages .message');
  const output = (page: Page) => page.locator('input[name="orientation"][value="output"]');
  const warns = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

  async function pasteTable(page: Page, text: string): Promise<void> {
    await paste(page, page.locator('#dmu-header'), text);
    await expect(page.locator('#paste-message')).toContainText('Pasted');
  }

  async function loadFiles(page: Page, files: ReturnType<typeof textFile>[]): Promise<void> {
    await page.locator('#status').evaluate((status) => void (status.textContent = ''));
    await page.locator('#params-file').setInputFiles(files);
  }
  const loaded = (page: Page) => expect(page.locator('#status')).toHaveText('Loaded parameters from params.txt.');

  async function expectChoices(page: Page): Promise<void> {
    await expect(inputs(page)).toHaveText(['Staff']);
    await expect(outputs(page)).toHaveText(['Patients']);
    await expect(restrictions(page)).toHaveValue('Staff <= 5');
    await expect(output(page)).toBeChecked();
  }

  async function saved(page: Page, press: () => Promise<void>): Promise<ReturnType<typeof textFile>> {
    const downloading = page.waitForEvent('download');
    await press();
    const download = await downloading;
    return { name: download.suggestedFilename(), mimeType: '', buffer: Buffer.from(await bytesOf(download)) };
  }

  test('what was saved for a pasted table is loaded again, in any order', async ({ page }) => {
    await open(page);
    await pasteTable(page, COPIED);
    await roleList(page, 'Staff').selectOption('Input');
    await roleList(page, 'Patients').selectOption('Output');
    await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
    await output(page).check();
    await page.locator('#tab-weights').click();
    await restrictions(page).fill('Staff <= 5');
    await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
    const params = await saved(page, () => page.locator('#params-save').click());
    expect(params.buffer.toString()).toContain('<DATA_FILE> {}\n');
    const data = await saved(page, async () => {
      await page.locator('#data-save').click();
      await page.locator('#save-dialog').getByRole('button', { name: 'Save', exact: true }).click();
    });
    expect([params.name, data.name]).toEqual(['parameters.txt', 'data.xlsx']);
    expect(await warns(page)).toBe(false);

    const status = page.locator('#status');
    for (const files of [[params, data], [data, params]]) {
      await open(page);
      await loadFiles(page, files);
      await expect(status).toHaveText('Loaded parameters from parameters.txt.');
      await expect(fileName(page)).toHaveText('File: data.xlsx');
      await expectChoices(page);
      await expect(message(page)).toHaveCount(0);
      expect(await warns(page)).toBe(false);
    }
    await runAndWait(page);

    // the data first, then the parameters alone
    await open(page);
    await page.locator('#data-file').setInputFiles([data]);
    await expect(fileName(page)).toHaveText('File: data.xlsx');
    await loadFiles(page, [params]);
    await expect(status).toHaveText('Loaded parameters from parameters.txt.');
    await expect(fileName(page)).toHaveText('File: data.xlsx');
    await expectChoices(page);
    await expect(message(page)).toHaveCount(0);
    expect(await warns(page)).toBe(false);
  });

  test('alone, it is used with pasted data that has one of its columns, and the others are named', async ({ page }) => {
    await open(page);
    await pasteTable(page, COPIED);
    await loadFiles(page, [textFile(LINES.replace('{Staff}', '{Staff;Nurses}'))]);
    await loaded(page);
    await expectChoices(page);
    await expect(fileName(page)).toHaveText('File: none (not saved)');
    await expect(message(page)).toHaveText(['Warning: The parameters name <Nurses>, which is not in the data.×']);
    // the choices changed, so the paste can't be undone; the data is still not saved
    await expect(page.locator('#paste-message')).toBeEmpty();
    expect(await warns(page)).toBe(true);

    // a later paste can be undone, and brings back what was loaded
    page.on('dialog', (dialog) => void dialog.accept());
    await pasteTable(page, 'DMU\tX\tY\nQ\t1\t2\n');
    await expect(inputs(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expectChoices(page);
  });

  test('with one data file, it asks before edited data is replaced', async ({ page }) => {
    await open(page);
    await pasteTable(page, 'DMU\tX\tY\nQ\t1\t2\n');
    const files = [textFile(LINES), textFile(DATA, 'wards.csv')];
    const question = page.waitForEvent('dialog', { timeout: 10_000 });
    const loading = loadFiles(page, files);
    const asked = await question;
    expect(asked.message()).toBe('The data has changes that are not saved. Discard them?');
    await asked.dismiss();
    await loading;
    await expect(headerInput(page, 0)).toHaveValue('X');
    await expect(output(page)).not.toBeChecked();
    await expect(page.locator('#paste-message')).toContainText('Pasted');

    page.on('dialog', (dialog) => void dialog.accept());
    await loadFiles(page, files);
    await loaded(page);
    await expect(fileName(page)).toHaveText('File: wards.csv');
    await expectChoices(page);
    await expect(page.locator('#paste-message')).toBeEmpty();
    expect(await warns(page)).toBe(false);
  });

  test('with several data files, or no column of its own on the page, only its options are loaded', async ({ page }) => {
    const NOT_LOADED = 'Warning: Cannot load data file: (none named). Parameters will be loaded without data.';
    await open(page);
    await loadFiles(page, [textFile(DATA, 'a.csv'), textFile(LINES), textFile(DATA, 'b.csv')]);
    await loaded(page);
    await expect(message(page)).toHaveText([`${NOT_LOADED} The parameters don't say which of the selected files is theirs. To load both, select the parameters file with only its data file.×`]);
    await expect(fileName(page)).toHaveText(/^File: none/);
    await expect(output(page)).toBeChecked();

    await open(page);
    await loadFiles(page, [textFile(LINES)]);
    await loaded(page);
    const together = 'To load both, select the parameters file and its data file together.';
    await expect(message(page)).toHaveText([`${NOT_LOADED} ${together}×`]);

    await open(page);
    await pasteTable(page, 'DMU\tX\tY\nQ\t1\t2\n');
    await roleList(page, 'X').selectOption('Input');
    await loadFiles(page, [textFile(LINES)]);
    await loaded(page);
    await expect(message(page)).toHaveText([`${NOT_LOADED} The data on the page has none of the columns that the parameters name. ${together}×`]);
    await expect(inputs(page)).toHaveText(['X']);
    await expect(restrictions(page)).toHaveValue('');
    await expect(output(page)).toBeChecked();
  });

  test('another parameters file selected with it is not taken for its data', async ({ page }) => {
    await open(page);
    const second = textFile(LINES.replace('{output}', '{input}'), 'second.TXT');
    await loadFiles(page, [textFile(LINES), second]);
    await loaded(page);
    await expect(message(page)).toHaveText([
      'Warning: Cannot load data file: (none named). Parameters will be loaded without data. To load both, select the parameters file and its data file together.×',
    ]);
    await expect(output(page)).toBeChecked();
    await expect(fileName(page)).toHaveText(/^File: none/);

    // with one data file among them, that is the one
    await open(page);
    await loadFiles(page, [textFile(LINES), second, textFile(DATA, 'wards.csv')]);
    await loaded(page);
    await expect(fileName(page)).toHaveText('File: wards.csv');
    await expectChoices(page);
  });

  test('Load without data loads only its options, whatever is selected', async ({ page }) => {
    await open(page);
    await pasteTable(page, COPIED);
    await page.getByRole('tab', { name: 'Parameters', exact: true }).click();
    await page.getByLabel('Load without data').check();
    for (const files of [[textFile(LINES)], [textFile(LINES), textFile(DATA, 'wards.csv')]]) {
      await loadFiles(page, files);
      await loaded(page);
      await expect(inputs(page)).toHaveCount(0);
      await expect(fileName(page)).toHaveText('File: none (not saved)');
      await expect(output(page)).toBeChecked();
      await expect(message(page)).toHaveCount(0);
    }
  });
});

test.describe('printing', () => {
  /** What the browser does before it prints, and after. */
  async function startPrinting(page: Page): Promise<void> {
    await page.evaluate(() => void window.dispatchEvent(new Event('beforeprint')));
    await page.emulateMedia({ media: 'print' });
  }
  async function endPrinting(page: Page): Promise<void> {
    await page.emulateMedia({ media: null });
    await page.evaluate(() => void window.dispatchEvent(new Event('afterprint')));
  }
  /** The text on the page, without what is hidden and what is in text boxes. */
  const shownText = (page: Page) => page.evaluate(() => document.body.innerText);
  const shownRows = (page: Page) => page.evaluate(() => [...document.querySelectorAll('tbody tr')].filter((row) => row.getClientRects().length).length);
  const shownControls = (page: Page) =>
    page.evaluate(() => [...document.querySelectorAll('button, input, select, textarea, progress, a, .run-bar')].filter((e) => e.getClientRects().length).length);
  const pagesOf = (pdf: Buffer) => pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length ?? 0;

  /** The text of each page of a PDF made by Chromium, without spaces: its glyphs, turned into characters by the table that each font has for copying. */
  function textOfPages(pdf: Buffer): string[] {
    const objects = new Map([...pdf.toString('latin1').matchAll(/(\d+) 0 obj\b([\s\S]*?)endobj/g)].map((m) => [m[1]!, m[2]!]));
    const reference = (object: string, key: string) => object.match(new RegExp(`/${key}\\s+(\\d+) 0 R`))![1]!;
    const stream = (id: string) => {
      const object = objects.get(id)!;
      const start = object.indexOf('stream\n') + 7;
      return inflateSync(Buffer.from(object.slice(start, object.lastIndexOf('endstream')), 'latin1')).toString('latin1');
    };
    const fonts = new Map<string, Map<string, string>>();
    const fontOf = (id: string) => {
      if (fonts.has(id)) return fonts.get(id)!;
      const table = stream(reference(objects.get(id)!, 'ToUnicode'));
      const font = new Map<string, string>();
      const hex = (code: number) => code.toString(16).padStart(4, '0').toUpperCase();
      for (const [, block] of table.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
        for (const [, glyph, text] of block!.matchAll(/<(\w+)> <(\w{4})/g)) font.set(glyph!, String.fromCharCode(parseInt(text!, 16)));
      }
      for (const [, block] of table.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
        for (const [, first, last, text] of block!.matchAll(/<(\w+)> <(\w+)> <(\w{4})>/g)) {
          for (let g = parseInt(first!, 16); g <= parseInt(last!, 16); g++) font.set(hex(g), String.fromCharCode(parseInt(text!, 16) + g - parseInt(first!, 16)));
        }
      }
      fonts.set(id, font);
      return font;
    };
    return [...objects.values()].filter((object) => /\/Type\s*\/Page\b/.test(object)).map((object) => {
      const names = new Map([...object.matchAll(/\/(F\d+) (\d+) 0 R/g)].map((m) => [m[1]!, m[2]!]));
      let font = new Map<string, string>();
      let text = '';
      for (const [, name, glyphs] of stream(reference(object, 'Contents')).matchAll(/\/(F\d+) [\d.]+ Tf|<([0-9A-Fa-f]+)>/g)) {
        if (name) font = fontOf(names.get(name)!);
        else text += glyphs!.match(/.{4}/g)!.map((glyph) => font.get(glyph.toUpperCase()) ?? '?').join('');
      }
      return text.replace(/\s/g, '');
    });
  }

  async function solveBook1(page: Page): Promise<void> {
    await open(page);
    await chooseExample(page, 'book1');
    await expect(page.locator('#status')).toHaveText(/^Loaded the example Book1/);
    await runAndWait(page);
  }

  test('a long result prints every row, and the same page of rows comes back', async ({ page, browserName }) => {
    await solveBook1(page);
    const pages = page.getByRole('navigation', { name: 'Efficiency pages' });
    await pages.getByRole('button', { name: 'Next page' }).press('Enter');
    await tableBox(page).evaluate((box) => (box.scrollTop = 300));
    await tableBox(page).focus();
    const names = () => tableBox(page).locator('tbody th').allTextContents();
    const before = await names();

    await startPrinting(page);
    expect(await shownRows(page)).toBe(1000);
    expect(await shownControls(page)).toBe(0);
    const text = await shownText(page);
    expect(text).toContain('Data from file: book1.csv');
    expect(text).toContain('Efficiency');
    expect(text).not.toContain('Page 2 of 5');
    // no box that scrolls, and nothing beside the page
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

    await endPrinting(page);
    expect(await shownRows(page)).toBeLessThan(300);
    expect(await names()).toEqual(before);
    await expect(pages).toContainText('Page 2 of 5');
    await expect(tableBox(page)).toBeFocused();
    expect(await tableBox(page).evaluate((box) => box.scrollTop)).toBe(300);

    // only Chromium makes a PDF from a test
    if (browserName !== 'chromium') return;
    const pdf = await page.pdf({ format: 'A4' });
    expect(pagesOf(pdf)).toBeGreaterThan(10);
    // the headings are on every page
    const texts = textOfPages(pdf);
    expect(texts).toHaveLength(pagesOf(pdf));
    for (const [i, text] of texts.entries()) expect(text, `page ${i + 1}`).toMatch(/InputorientationDMUVRS\d/);
    expect(await names()).toEqual(before);
    await expect(tableBox(page)).toBeFocused();
    expect(await tableBox(page).evaluate((box) => box.scrollTop)).toBe(300);
  });

  test('the chosen model is printed as text, with the notes and the notice', async ({ page }) => {
    await solveHospitals(page, { rts: ['CRS', 'VRS'], twoPhase: true });
    await solutionTab(page, 'Peers').click();
    await page.getByRole('radio', { name: 'Input orientation, VRS', exact: true }).check();
    await startPrinting(page);
    let text = await shownText(page);
    expect(text).toContain('Peers: Input orientation, VRS\n');
    expect(text).not.toContain('Input orientation, CRS');
    expect(text).toContain('Advanced options used: ');
    expect(text).not.toContain('out of date');
    await endPrinting(page);

    await page.locator('input[value="USE_SUPER_EFFICIENCY"]').check();
    await startPrinting(page);
    expect(await shownText(page)).toContain('These results are out of date. You changed the settings after this run.');
    await expect(page.locator('.out-of-date strong').filter({ visible: true })).toHaveText('These results are out of date.');
    await endPrinting(page);

    await page.locator('input[value="MAXIMIZE_SLACKS"]').uncheck();
    await runAndWait(page);
    await solutionTab(page, 'Targets').click();
    await startPrinting(page);
    text = await shownText(page);
    expect(text).toContain('Super efficiency: for a DMU with efficiency above 1');
    expect(text).not.toContain('out of date');
  });

  test('a single model is named too, and the meaning of a status is printed', async ({ page }) => {
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1\nA,1,1\nB,2,3\nC,4,4\n'));
    await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
    await page.getByRole('combobox', { name: 'Use I1 as' }).selectOption('Input');
    await page.getByRole('combobox', { name: 'Use O1 as' }).selectOption('Output');
    await openAdvanced(page);
    await page.locator('input[value="USE_SUPER_EFFICIENCY"]').check();
    await runAndWait(page);
    await solutionTab(page, 'Targets').click();
    await startPrinting(page);
    const text = await shownText(page);
    expect(text).toContain('Targets: Input orientation, VRS');
    expect(text).toContain('Infeasible: No score exists for this DMU with these settings.');
  });

  test('the data table prints every row as text, and typing goes on as before', async ({ page, browserName }) => {
    await open(page);
    await chooseExample(page, 'book1');
    await expect(page.locator('#status')).toHaveText(/^Loaded the example Book1/);
    await page.locator('#modify-table summary').click();
    await page.getByRole('button', { name: 'Next page', exact: true }).click();
    await page.locator('input[data-kind="select-row"][data-row="52"]').check();
    const edited = page.locator('input[data-kind="cell"][data-row="70"][data-column="1"]');
    await edited.fill('12.');
    await edited.evaluate((input: HTMLInputElement) => input.setSelectionRange(1, 2));
    const place = () =>
      page.evaluate(() => {
        const input = document.activeElement as HTMLInputElement;
        const box = document.getElementById('data-table-wrap')!;
        return [input.dataset.row, input.dataset.column, input.value, input.selectionStart, input.selectionEnd, box.scrollTop, box.scrollLeft, window.scrollY];
      });
    const before = await place();

    await startPrinting(page);
    // the browser can say so twice
    await page.evaluate(() => void window.dispatchEvent(new Event('beforeprint')));
    expect(await shownRows(page)).toBe(1000);
    expect(await shownControls(page)).toBe(0);
    const text = await shownText(page);
    expect(text).toContain('File: book1.csv*');
    expect(text).toContain('12.');
    expect(text).toContain('Use column as');
    expect(text).toContain('Output');
    expect(text).not.toContain('Press Enter');
    await endPrinting(page);
    expect(await shownRows(page)).toBeLessThan(100);
    expect(await place()).toEqual(before);
    await page.evaluate(() => void window.dispatchEvent(new Event('afterprint')));
    expect(await place()).toEqual(before);
    await expect(page.locator('input[data-kind="select-row"][data-row="52"]')).toBeChecked();

    if (browserName !== 'chromium') return;
    expect(pagesOf(await page.pdf({ format: 'A4' }))).toBeGreaterThan(10);
    expect(await place()).toEqual(before);
  });

  /** How wide the print is at the width of an A4 page, as a part of it. Chrome makes a page that is too wide smaller, but only to two thirds: it cuts off what is beyond 1.5. */
  async function printedWidth(page: Page): Promise<number> {
    await page.setViewportSize({ width: 698, height: 1000 });
    await startPrinting(page);
    return page.evaluate(() => Math.max(...[...document.querySelectorAll('tr')].map((row) => row.getBoundingClientRect().right)) / document.documentElement.clientWidth);
  }

  test('the scores of 16 models fit on a page, and are not broken', async ({ page }) => {
    await solveHospitals(page, { rts: ['CRS', 'VRS', 'NIRS', 'NDRS'], orientation: 'both', twoPhase: true });
    expect(await printedWidth(page)).toBeLessThan(1.5);
    const lines = await page.evaluate(() =>
      [...document.querySelectorAll('tbody td.num')].filter((cell) => cell.getClientRects().length).map((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getClientRects().length;
      }),
    );
    expect(lines).toHaveLength(14 * 16);
    expect(Math.max(...lines)).toBe(1);
  });

  for (const columns of [6, 7, 8, 9, 30]) {
    test(`a data table with ${columns} columns of long numbers fits on a page`, async ({ page }) => {
      await open(page);
      const line = (name: string, value: (c: number) => string) => [name, ...Array.from({ length: columns }, (_, c) => value(c))].join();
      // one cell with a text without spaces, in the first column
      const rows = [line('DMU', (c) => `VeryLongCategoryName${c}`), line('AHospitalWithAVeryLongName', () => '64371596.998346107'), line('B', (c) => (c ? '-4371596.99834e-100' : 'x'.repeat(200)))];
      await page.locator('#data-file').setInputFiles(csvFile(rows.join('\n')));
      await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
      expect(await printedWidth(page)).toBeLessThan(1.5);
    });
  }

  /** A long and wide Peer count table: every DMU, and a column for each of more than 100 peers. */
  test('a table with more than 100 columns is printed in blocks, each column once', async ({ page, browserName }) => {
    await open(page);
    // points on a sphere, so that most are efficient, from a fixed sequence
    let seed = 1;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const rows = Array.from({ length: 300 }, (_, d) => {
      const values = Array.from({ length: 10 }, () => 0.2 + random());
      const length = Math.hypot(...values.slice(5));
      return [`D${d + 1}`, ...values.map((v, i) => (i < 5 ? 2 - v / Math.hypot(...values.slice(0, 5)) : v / length).toFixed(6))].join();
    });
    await page.locator('#data-file').setInputFiles(csvFile(['DMU,I1,I2,I3,I4,I5,O1,O2,O3,O4,O5', ...rows].join('\n')));
    await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
    for (let i = 1; i <= 5; i++) {
      await page.getByRole('combobox', { name: `Use I${i} as` }).selectOption('Input');
      await page.getByRole('combobox', { name: `Use O${i} as` }).selectOption('Output');
    }
    await runAndWait(page);
    await solutionTab(page, 'Peer count').click();
    const table = (visible: boolean) =>
      page.evaluate(
        (only) =>
          [...document.querySelectorAll<HTMLTableElement>('table.sheet')]
            .filter((t) => (only ? t.getClientRects().length : t.closest('[role="tabpanel"]:not([hidden])') && t.closest('#solution-view')))
            .map((t) => [...t.rows].map((row) => [...row.cells].map((cell) => cell.textContent))),
        visible,
      );
    const [screen] = (await table(false)).slice(-1);
    expect(screen![0]!.length).toBeGreaterThan(100);

    expect(await printedWidth(page)).toBeLessThan(1.5);
    const blocks = await table(true);
    expect(blocks.length).toBeGreaterThan(5);
    // the headings, the DMUs and the totals
    for (const block of blocks) expect(block).toHaveLength(302);
    // side by side again, without the DMUs that each block repeats, they are the table
    for (const [r, row] of screen!.slice(0, 200).entries()) {
      for (const block of blocks) expect(block[r]![0]).toBe(row[0]);
      expect([row[0], ...blocks.flatMap((block) => block[r]!.slice(1))]).toEqual(row);
    }

    if (browserName !== 'chromium') return;
    const text = textOfPages(await page.pdf({ format: 'A4' }));
    for (const page of text) expect(page).toMatch(/DMU/);
  });

  test('a column that cannot be used is printed with the reason, as on screen', async ({ page }) => {
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,I2,I3,O1\nA,1,x,,1\nB,2,3,,3\n'));
    await expect(page.locator('#status')).toHaveText(/^Loaded data\.csv/);
    await page.getByRole('combobox', { name: 'Use I1 as' }).selectOption('Input');
    await page.getByRole('combobox', { name: 'Use O1 as' }).selectOption('Output');
    // a chosen column that loses its heading and its data
    await page.locator('input[data-kind="header"][data-column="0"]').fill('');
    for (const row of [0, 1]) await page.locator(`input[data-kind="cell"][data-row="${row}"][data-column="0"]`).fill('');
    await page.locator('input[data-kind="cell"][data-row="0"][data-column="3"]').fill('-1');
    await expect(page.locator('#data-table-wrap .column-problem')).toHaveText(['Run stops: no heading', "Can't use: check its cells", "Can't use: no data", 'Run stops: check its cells']);
    await startPrinting(page);
    await expect(page.locator('#print-view thead tr').first().locator('td')).toHaveText([
      'Input (run stops: no heading)',
      "Not used (can't use: check its cells)",
      "Not used (can't use: no data)",
      'Output (run stops: check its cells)',
    ]);
  });

  test('a late end of printing does not move a page that is in use again', async ({ page }) => {
    await open(page);
    await page.evaluate(() => window.scrollTo(0, 150));
    await page.locator('input[data-kind="name"][data-row="2"]').focus();
    await startPrinting(page);
    await page.emulateMedia({ media: null });
    const later = page.locator('input[data-kind="name"][data-row="4"]');
    await later.click();
    await page.keyboard.type('Later');
    await page.evaluate(() => window.scrollTo(0, 40));
    // Firefox still moves the page a little, to keep what is shown in place
    const moved = await page.evaluate(() => new Promise<number>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.scrollY)))));
    expect(moved).toBeLessThan(100);
    await endPrinting(page);
    await expect(later).toBeFocused();
    await expect(later).toHaveValue('Later');
    expect(await page.evaluate(() => window.scrollY)).toBe(moved);
  });

  test('without a solution and with an empty table, what is there is printed', async ({ page }) => {
    const errors: Error[] = [];
    page.on('pageerror', (error) => errors.push(error));
    await open(page);
    await startPrinting(page);
    expect(await shownText(page)).toContain('File: none');
    expect(await shownRows(page)).toBe(20);
    await endPrinting(page);
    await page.getByRole('tab', { name: 'Solution', exact: true }).click();
    await startPrinting(page);
    expect(await shownText(page)).toContain('Run a model to see its solution here.');
    await endPrinting(page);
    expect(errors).toEqual([]);
  });

  test('a run that ends, and an edit, while printing are on the page afterwards', async ({ page }) => {
    await solveHospitals(page, { rts: ['CRS'] });
    await startPrinting(page);
    await page.locator('input[name="rts"][value="VRS"]').dispatchEvent('click');
    await page.locator('#run').dispatchEvent('click');
    await expect(page.locator('#solution-view thead tr').last().locator('th')).toHaveText(['DMU', 'CRS', 'VRS', 'Returns to scale']);
    await endPrinting(page);
    await expect(tableBox(page).locator('thead tr').last().locator('th')).toHaveText(['DMU', 'CRS', 'VRS', 'Returns to scale']);
    await expect(tableBox(page).locator('tbody tr')).toHaveCount(14);
    await expect(page.locator('#solution-notice')).toBeEmpty();
    // the next print has the new results
    await startPrinting(page);
    expect(await shownText(page)).toContain('VRS');
  });

  test('an open dialog is not printed, and stays open', async ({ page }) => {
    await open(page);
    await chooseExample(page, 'page181');
    await expect(page.locator('#status')).toHaveText(/^Loaded the example Hospitals/);
    await page.getByRole('button', { name: 'Save data as…' }).click();
    const name = page.locator('#save-name');
    await name.fill('mine');
    await startPrinting(page);
    expect(await shownControls(page)).toBe(0);
    expect(await shownRows(page)).toBe(14);
    expect(await shownText(page)).not.toContain('Save data as');
    await endPrinting(page);
    await expect(page.locator('#save-dialog')).toBeVisible();
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('mine');
  });

  test('the colours are light, also in dark mode', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await solveHospitals(page, { rts: ['CRS'] });
    await openAdvanced(page);
    await page.locator('input[value="USE_SUPER_EFFICIENCY"]').check();
    const colours = () =>
      page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('.out-of-date, table.sheet thead th')]
          .filter((e) => e.getClientRects().length)
          .map((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).color].map((c) => Math.max(...c.match(/\d+/g)!.slice(0, 3).map(Number)))),
      );
    await startPrinting(page);
    const printed = await colours();
    expect(printed.length).toBeGreaterThan(2);
    for (const [background, text] of printed) {
      expect(background).toBeGreaterThan(240);
      expect(text).toBeLessThan(50);
    }
    await endPrinting(page);
    expect((await colours())[0]![0]).toBeLessThan(50);
  });
});
