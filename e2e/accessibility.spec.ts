/**
 * Using the page with the keyboard, a screen reader or a small window
 * (Chromium, Firefox, WebKit): what loads, where the focus goes, what is in
 * view and what the status says.
 */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseExample, csvFile, open, openAdvanced, runAndWait } from './page.ts';

const status = (page: Page) => page.locator('#status');

test.describe('the examples', () => {
  const list = (page: Page) => page.getByRole('combobox', { name: 'Example data' });
  const loadButton = (page: Page) => page.getByRole('button', { name: 'Load example', exact: true });
  const fileName = (page: Page) => page.locator('#data-file-name');

  test('choosing in the list with the arrow keys loads nothing', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', (request) => requests.push(request.url()));
    await open(page);
    const before = await fileName(page).textContent();
    await list(page).focus();
    const first = await list(page).inputValue();
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp']) await page.keyboard.press(key);
    // some engines open the list with an arrow key, and choose with Enter
    await page.keyboard.press('Enter');
    await list(page).selectOption('book1');
    expect(await list(page).inputValue()).not.toBe(first);
    await page.waitForTimeout(300);
    await expect(fileName(page)).toHaveText(before!);
    await expect(status(page)).toHaveText('Ready.');
    expect(requests.filter((url) => url.includes('/samples/'))).toEqual([]);
  });

  test('the button loads the example shown in the list, and both stay as they are', async ({ page }) => {
    await open(page);
    // one is always shown, so that the button always has something to load
    await expect(list(page).getByRole('option')).toHaveText(['Hospitals (14 DMUs)', 'Issue #2 example (5 DMUs)', 'Book1 (1000 DMUs)']);
    await loadButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(status(page)).toHaveText(/^Loaded the example Hospitals/);
    await expect(fileName(page)).toHaveText('File: page181.csv');
    await expect(list(page)).toHaveValue('page181');
    await expect(loadButton(page)).toBeFocused();
    await list(page).selectOption('issue2');
    await loadButton(page).click();
    await expect(fileName(page)).toHaveText('File: issue2.csv');
    await expect(list(page)).toHaveValue('issue2');
  });
});

test.describe('the result tables', () => {
  test('each heading of an orientation belongs to its columns', async ({ page }) => {
    await open(page);
    await chooseExample(page, 'page181');
    await expect(status(page)).toHaveText(/^Loaded the example Hospitals/);
    await page.locator('input[name="rts"][value="CRS"]').check();
    await page.locator('input[name="rts"][value="VRS"]').check();
    await page.locator('input[name="orientation"][value="both"]').check();
    await runAndWait(page);
    const table = page.getByRole('region', { name: 'Efficiency', exact: true }).locator('table');
    const { groups, headings, columns } = await table.evaluate((element: HTMLTableElement) => ({
      groups: [...element.querySelectorAll(':scope > colgroup')].map((group) => (group as HTMLTableColElement).span),
      headings: [...element.tHead!.rows[0]!.cells].map((cell) => ({ text: cell.textContent, span: cell.colSpan })),
      columns: element.tHead!.rows[1]!.cells.length,
    }));
    expect(headings.filter(({ text }) => text).map(({ text }) => text)).toEqual(['Input orientation', 'Output orientation', 'Input orientation', 'Output orientation']);
    // a heading with scope="colgroup" is linked to the columns of the group it starts in
    expect(groups).toEqual(headings.map(({ span }) => span));
    expect(groups.reduce((sum, span) => sum + span, 0)).toBe(columns);
    // a table with one row of headings needs no groups
    await page.locator('#solution-view').getByRole('tab', { name: 'Parameters', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Parameters', exact: true }).locator('colgroup')).toHaveCount(0);
  });

  test('the box has the name of the table, and the caption says which rows it has', async ({ page }) => {
    await open(page);
    await chooseExample(page, 'book1');
    await expect(status(page)).toHaveText(/^Loaded the example Book1/);
    await runAndWait(page);
    const box = page.getByRole('region', { name: 'Efficiency', exact: true });
    await expect(box.getByRole('table')).toHaveAccessibleName('Rows 1 to 200 of 1000');
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(box.getByRole('table')).toHaveAccessibleName('Rows 201 to 400 of 1000');
  });
});
