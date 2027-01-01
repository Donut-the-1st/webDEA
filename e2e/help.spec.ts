/**
 * The guide (help.html): it opens from the page, works for everyone, and what
 * it says about the example and the page's labels is true.
 *
 * In the guide, a number that comes from a run of the example is in an element
 * with data-result="tab > DMU > column", with the model after the tab and the
 * peer or category after the DMU where the table has them, such as
 * "Targets, Input orientation, CRS > H1 > Nurses > Target". It starts with
 * "Super efficiency > " if that is ticked too, or with "Output orientation > "
 * if that is chosen instead of the input orientation. Names of the page are in <strong>.
 */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { STATUS_MEANINGS } from '../src/ui/screen-tables.ts';
import { chooseExample, csvFile, open, openAdvanced, paste, runAndWait } from './page.ts';

const SECTIONS = ['Try the example', 'Use your own data', 'Options', 'Results', 'Saving and limits', 'Problems with webDEA'];

const spaces = (text: string) => text.replace(/\s+/g, ' ').trim();
const sidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('Help at the top of the page opens the guide in a new tab, and the work stays', async ({ page, context }) => {
  await open(page);
  await chooseExample(page, 'page181');
  await expect(page.locator('#data-file-name')).toHaveText('File: page181.csv');
  const opening = context.waitForEvent('page');
  await page.getByRole('banner').getByRole('link', { name: 'Help (new tab)', exact: true }).click();
  const guide = await opening;
  await guide.waitForLoadState();
  expect(new URL(guide.url()).pathname).toBe(new URL('help.html', page.url()).pathname);
  await expect(guide.getByRole('heading', { level: 1 })).toHaveText(['How to use webDEA']);
  await expect(page.locator('#data-file-name')).toHaveText('File: page181.csv');
  await expect(guide.locator('body > p').first()).toHaveText('Open webDEA. If you came here from webDEA, your work is still open in its own tab.');
  await guide.getByRole('link', { name: 'Open webDEA', exact: true }).click();
  await expect(guide.locator('#data-file-name')).toBeVisible();
});

test('every heading is in the list of contents, and its link goes there', async ({ page }) => {
  await page.goto('./help.html');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveTitle('How to use webDEA');
  await expect(page.locator('main h2')).toHaveText(SECTIONS);
  const headings = await page.locator('main :is(h2, h3)').evaluateAll((all) => all.map((h) => [`#${h.id}`, h.textContent]));
  const links = await page.getByRole('navigation', { name: 'Contents' }).getByRole('link').evaluateAll((all) => all.map((a) => [a.getAttribute('href'), a.textContent]));
  expect(links).toEqual(headings);
  for (const [href, text] of links) {
    await page.locator(`nav a[href="${href}"]`).click();
    await expect(page.getByRole('heading', { name: text!, exact: true })).toBeInViewport();
  }
});

test('every link works', async ({ page }) => {
  await page.goto('./help.html');
  const here = page.url();
  const links = await page.locator('a').evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href));
  const ids = await page.locator('[id]').evaluateAll((all) => all.map((element) => element.id));
  expect(new Set(ids).size).toBe(ids.length);
  const elsewhere = new Set<string>();
  for (const link of new Set(links)) {
    const url = new URL(link);
    if (url.origin !== new URL(here).origin) elsewhere.add(link);
    else if (url.pathname === new URL(here).pathname) expect(ids, link).toContain(url.hash.slice(1));
    else {
      const response = await page.request.get(link);
      expect(response.status(), link).toBe(200);
      // a server can answer with the first page for an address that does not exist
      if (url.hash) expect(await response.text(), link).toContain(`id="${url.hash.slice(1)}"`);
      if (url.pathname.endsWith('.png')) expect(response.headers()['content-type'], link).toBe('image/png');
    }
  }
  expect([...elsewhere].sort()).toEqual(['https://araith.github.io/pyDEA/', 'https://github.com/Donut-the-1st/webDEA/issues']);
});

test('every picture loads, has a description, and keeps its place while it loads', async ({ page }) => {
  await page.goto('./help.html');
  const pictures = page.locator('img');
  await expect(pictures).toHaveCount(4);
  for (const picture of await pictures.all()) {
    await picture.scrollIntoViewIfNeeded();
    await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
    const { alt, width, height, natural } = await picture.evaluate((img: HTMLImageElement) => ({
      alt: img.alt,
      width: Number(img.getAttribute('width')),
      height: Number(img.getAttribute('height')),
      natural: [img.naturalWidth, img.naturalHeight],
    }));
    expect(alt.length).toBeGreaterThan(40);
    // they are made with two pixels for each one of the page
    expect([width * 2, height * 2]).toEqual(natural);
  }
});

for (const [width, colorScheme] of [[320, 'light'], [320, 'dark'], [1280, 'dark']] as const) {
  test(`at ${width} pixels in ${colorScheme} colours it doesn't scroll sideways`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.emulateMedia({ colorScheme });
    await page.goto('./help.html');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await sidewaysScroll(page)).toBe(0);
    // nothing is cut off either
    const wide = await page.locator('main *').evaluateAll((all) =>
      all.filter((element) => element.getBoundingClientRect().right > document.documentElement.clientWidth).map((element) => element.outerHTML.slice(0, 80)),
    );
    expect(wide).toEqual([]);
    const background = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    expect(background).toBe(colorScheme === 'dark' ? 'rgb(13, 17, 23)' : 'rgb(255, 255, 255)');
  });
}

test('the guide is there without JavaScript, and can be printed', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
  const page = await context.newPage();
  await page.goto('./help.html');
  for (const media of ['screen', 'print'] as const) {
    await page.emulateMedia({ media });
    for (const name of SECTIONS) await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  await context.close();
});

/** The results on the page, by the addresses that the guide uses. */
async function results(page: Page, prefix: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const tab of ['Efficiency', 'Peers', 'Peer count', 'Targets']) {
    await page.locator('#solution-view').getByRole('tab', { name: tab, exact: true }).click();
    const panel = page.locator('#solution-view [role="tabpanel"]:not([hidden])');
    const models = await panel.locator('fieldset label').allTextContents();
    for (const model of models.length ? models.map(spaces) : ['']) {
      if (model) await panel.getByRole('radio', { name: model, exact: true }).check();
      const cells = await panel.locator('table').evaluate((table, keyed) => {
        const text = (cell: Element) => cell.textContent ?? '';
        const headings = [...table.querySelectorAll('thead tr:last-child > *')].map(text);
        let dmu = '';
        return [...table.querySelectorAll('tbody tr')].flatMap((row) => {
          const [first, ...rest] = [...row.children];
          if (first!.tagName === 'TH') dmu = text(first!);
          // on these tabs a DMU has a row for each peer or category
          const key = keyed ? [dmu, text(rest[0]!)] : [dmu];
          return rest.slice(keyed ? 1 : 0).map((cell, i) => [[...key, headings[i + (keyed ? 2 : 1)]].join(' > '), text(cell)] as const);
        });
      }, tab === 'Peers' || tab === 'Targets');
      for (const [place, text] of cells) found.set(`${prefix}${tab}${model ? `, ${model}` : ''} > ${place}`, text);
    }
  }
  return found;
}

test('the results in the guide are those of a run of the example', async ({ page }) => {
  await page.goto('./help.html');
  const claims = await page.locator('[data-result]').evaluateAll((all) => all.map((element) => [element.getAttribute('data-result')!, element.textContent!] as const));
  expect(claims.length).toBeGreaterThan(15);

  // as the guide says to do it
  await open(page);
  await chooseExample(page, 'page181');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example/);
  await page.getByRole('checkbox', { name: 'CRS: Constant' }).check();
  await runAndWait(page);
  const found = await results(page, '');
  await openAdvanced(page);
  await page.getByRole('checkbox', { name: /^Super efficiency/ }).check();
  await runAndWait(page);
  for (const [place, text] of await results(page, 'Super efficiency > ')) found.set(place, text);

  await page.getByRole('checkbox', { name: /^Super efficiency/ }).uncheck();
  await page.getByRole('radio', { name: 'Output: Increase outputs', exact: true }).check();
  await runAndWait(page);
  for (const [place, text] of await results(page, 'Output orientation > ')) found.set(place, text);

  for (const [place, text] of claims) {
    const result = found.get(place);
    expect(result, place).toBeDefined();
    const digits = text.replace(/[,%]/g, '').replace('−', '-');
    const value = Number(result) * (text.endsWith('%') ? 100 : 1);
    // the guide rounds some of them
    expect(digits, place).toBe(Number.isNaN(value) ? result : value.toFixed(digits.split('.')[1]?.length ?? 0));
  }
});

test('the names that the guide uses are on the page', async ({ page }) => {
  await page.goto('./help.html');
  const names = [...new Set(await page.locator('main strong').allTextContents())].map(spaces);
  expect(names.length).toBeGreaterThan(40);

  await open(page);
  let text = '';
  const read = async () => (text += spaces((await page.locator('body').textContent())!));
  await chooseExample(page, 'page181');
  await expect(page.locator('#status')).toHaveText(/^Loaded the example/);
  await page.getByRole('checkbox', { name: 'CRS: Constant' }).check();
  await openAdvanced(page);
  await page.getByRole('checkbox', { name: /^Peel the onion/ }).check();
  await runAndWait(page);
  // a tab is filled when it is opened
  await page.getByRole('tab', { name: 'Targets', exact: true }).click();
  await read();
  await page.getByRole('checkbox', { name: 'CRS: Constant' }).uncheck();
  const openRanks = () => page.getByRole('tab', { name: 'Onion rank', exact: true }).click();
  await page.getByRole('checkbox', { name: /^Super efficiency/ }).check();
  await runAndWait(page);
  await openRanks();
  await expect(page.locator('#solution-view')).toContainText('Extreme efficient');
  await read();
  // a tolerance that is too large stops peel the onion, and a DMU then has no valid score although there are no weight restrictions
  await page.getByRole('checkbox', { name: /^Super efficiency/ }).uncheck();
  await page.getByRole('radio', { name: /^Multiplier/ }).check();
  for (const [tolerance, rank] of [['0.000006', 'Not ranked: peel the onion stopped early'], ['0.00001', 'Infeasible/unbounded']] as const) {
    await page.locator('#tolerance').fill(tolerance);
    await runAndWait(page);
    await expect(page.locator('#solution-view')).toContainText('No valid score: weight restrictions are inconsistent with the data');
    await openRanks();
    await expect(page.locator('#solution-view')).toContainText(rank);
    await read();
  }
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  await paste(page, page.locator('input[data-kind="cell"]').first(), '1\t2\r\n3\t4\r\n');
  await expect(page.locator('#paste-message')).toContainText('Undo');
  await read();
  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('#data-file').setInputFiles(csvFile('Bank,Staff,Staff,Loans,\nA,1,2,n/a,5\n'));
  await expect(page.locator('#data-table-wrap')).toContainText('no heading');
  await read();
  expect(names.filter((name) => !text.includes(name))).toEqual([]);
});

test('the options that the guide says are used by default are chosen when the page opens', async ({ page }) => {
  await page.goto('./help.html');
  const names = await page.locator('#options-default strong').allTextContents();
  expect(names).toHaveLength(5);
  await open(page);
  await openAdvanced(page);
  const chosen = await page.locator('#panel-params input:checked').evaluateAll((all) => all.map((input) => (input as HTMLInputElement).labels![0]!.textContent!));
  expect(chosen.map(spaces)).toEqual(names);
});

test('with dummy values, the Efficiency tab has the column that the guide names', async ({ page }) => {
  await page.goto('./help.html');
  const name = (await page.locator('#gap-column').textContent())!;
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile('Bank,Staff,Cost,Loans\nA,1,2,5\nB,,3,4\n'));
  await page.getByRole('combobox', { name: 'Use Staff as' }).selectOption('Input');
  await page.getByRole('combobox', { name: 'Use Cost as' }).selectOption('Input');
  await page.getByRole('combobox', { name: 'Use Loans as' }).selectOption('Output');
  await openAdvanced(page);
  await page.getByRole('radio', { name: /^Dummy values/ }).check();
  await runAndWait(page);
  const table = page.locator('#solution-view [role="tabpanel"]:not([hidden]) table');
  await expect(table.getByRole('columnheader', { name, exact: true })).toBeVisible();
  await expect(table.getByRole('row').filter({ hasText: 'No value for Staff' }).getByRole('rowheader')).toHaveText('B');
});

test('the guide explains each status word as the page does', async ({ page }) => {
  await page.goto('./help.html');
  const rows = await page.locator('#status-words tbody tr').evaluateAll((all) => all.map((row) => [...row.children].map((cell) => cell.textContent!.replace(/\s+/g, ' ').trim())));
  expect(Object.fromEntries(rows)).toEqual(STATUS_MEANINGS);
});
