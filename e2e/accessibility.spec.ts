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

/**
 * For each text box, list and button that is shown and not disabled: the
 * contrast of its border with what is around it and with its inside. A filled
 * button is seen by its fill, so there only the fill and its surroundings count.
 */
function borderContrasts(page: Page): Promise<{ control: string; around: number; inside: number }[]> {
  return page.evaluate(() => {
    type Colour = [number, number, number, number];
    const read = (text: string): Colour => {
      const numbers = text.match(/[\d.]+/g)!.map(Number);
      return [numbers[0]!, numbers[1]!, numbers[2]!, numbers[3] ?? 1];
    };
    const over = (top: Colour, below: Colour): Colour => [0, 1, 2].map((i) => top[i]! * top[3] + below[i]! * (1 - top[3])).concat(1) as Colour;
    /** The colour behind what is in this element. */
    const background = (element: Element | null): Colour => {
      if (!element) return [255, 255, 255, 1];
      const own = read(getComputedStyle(element).backgroundColor);
      return own[3] === 1 ? own : over(own, background(element.parentElement));
    };
    const luminance = (colour: Colour) => {
      const [r, g, b] = colour.slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (a: Colour, b: Colour) => {
      const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
      return (light! + 0.05) / (dark! + 0.05);
    };
    // tabs are text with a line below, and the cells of the data table have the lines of the table
    const controls = document.querySelectorAll<HTMLElement>(
      'button:not([role="tab"]), .button, select, textarea, input[type="text"]:not(table.data input), input[type="number"]',
    );
    return [...controls]
      .filter((control) => control.checkVisibility() && !control.matches(':disabled'))
      .map((control) => {
        const around = background(control.parentElement);
        const fill = background(control);
        const style = getComputedStyle(control);
        const border = parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none' ? over(read(style.borderTopColor), fill) : around;
        const filled = contrast(fill, around);
        return {
          control: control.id || control.getAttribute('aria-label') || control.textContent!.trim(),
          around: contrast(border, around),
          inside: filled >= 3 ? filled : contrast(border, fill),
        };
      });
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the borders of text boxes, lists and buttons have a contrast of at least 3:1: ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await open(page);
    const check = async (...expected: string[]) => {
      const controls = await borderContrasts(page);
      for (const control of expected) expect(controls.map((c) => c.control)).toContain(control);
      expect(controls.filter(({ around, inside }) => around < 3 || inside < 3)).toEqual([]);
    };
    // a column not used, one that is chosen, one that can't be used and one that stops the run
    await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1,Bad,Free\nA,1,3,x,1\nB,4,1,2,2\n'));
    await expect(status(page)).toHaveText(/^Loaded data\.csv/);
    await page.getByRole('combobox', { name: 'Use I1 as' }).selectOption('Input');
    await page.getByRole('combobox', { name: 'Use O1 as' }).selectOption('Output');
    await page.locator('#modify-table > summary').click();
    await openAdvanced(page);
    await check('data-save', 'sample', 'load-sample', 'row-count', 'clear-all', 'Use I1 as', 'Use Free as', 'tolerance', 'run', 'data-page-size', 'Load data…');
    await page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]').fill('x');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    // it says to select rows first
    await page.locator('#remove-rows').click();
    await page.getByRole('tab', { name: 'Weights editor' }).click();
    await check('Dismiss error', 'Dismiss message', 'Use I1 as', 'weights-ABS_WEIGHT_RESTRICTIONS', 'validate-weights');
    await page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]').fill('1');
    await runAndWait(page);
    await page.locator('input[name="solution-format"][value="csv"]').check();
    await check('solution-save', 'csv-style');
    for (const id of ['save-dialog', 'sheet-dialog', 'title-dialog', 'decimal-dialog']) {
      await page.locator(`#${id}`).evaluate((dialog: HTMLDialogElement) => dialog.showModal());
      await check('Cancel');
      await page.locator(`#${id}`).evaluate((dialog: HTMLDialogElement) => dialog.close());
    }
  });
}

test.describe('at 320 pixels', () => {
  // no spaces to break a line at
  const LONG = 'a_data_file_with_a_long_name_and_no_spaces_2026_final.csv';
  const HEADING = 'Number_of_full_time_doctors_and_nurses_in_all_wards';
  const pageWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await open(page);
  });

  test('the page does not scroll sideways on any tab, and the tables do', async ({ page }) => {
    await openAdvanced(page);
    await page.locator('#modify-table > summary').click();
    const load = async (name: string) => {
      await page.locator('#data-file').setInputFiles({ ...csvFile(`DMU,${HEADING},Patients,Visits\nA,1,3,1\nB,4,1,2\nC,2,2,2\n`), name });
      await expect(page.locator('#data-file-name')).toHaveText(`File: ${name}`);
    };
    await load('first.csv');
    await page.getByRole('combobox', { name: `Use ${HEADING} as` }).selectOption('Input');
    await page.getByRole('combobox', { name: 'Use Patients as' }).selectOption('Output');
    // the message about the kept choices names them
    await load(LONG);
    await expect(page.locator('#messages')).toContainText(HEADING);
    for (const value of ['CRS', 'VRS', 'NIRS', 'NDRS']) await page.locator(`input[name="rts"][value="${value}"]`).check();
    await page.locator('input[value="USE_SUPER_EFFICIENCY"]').check();
    expect(await pageWidth(page)).toBeLessThanOrEqual(320);
    const scrollsSideways = (selector: string) => page.locator(selector).filter({ visible: true }).evaluate((box) => box.scrollWidth > box.clientWidth);
    expect(await scrollsSideways('#data-table-wrap')).toBe(true);
    await page.getByRole('tab', { name: 'Weights editor' }).click();
    expect(await pageWidth(page)).toBeLessThanOrEqual(320);

    await runAndWait(page);
    await page.locator('input[name="solution-format"][value="csv"]').check();
    expect(await scrollsSideways('#solution-view .table-wrap')).toBe(true);
    const tabs = page.locator('#solution-view').getByRole('tab');
    expect(await tabs.count()).toBeGreaterThanOrEqual(7);
    for (const tab of await tabs.all()) {
      await tab.click();
      expect(await pageWidth(page)).toBeLessThanOrEqual(320);
    }
  });

  test('the links below the page are in view above the run bar when they have the focus', async ({ page }) => {
    const links = page.locator('footer a');
    expect(await links.count()).toBeGreaterThan(0);
    const check = async () => {
      for (const link of await links.all()) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await link.focus();
        const bar = (await page.locator('.run-bar').boundingBox())!;
        // a link can go over two lines
        await expect
          .poll(async () => {
            const box = (await link.boundingBox())!;
            return box.y >= 0 && box.y + box.height <= bar.y;
          })
          .toBe(true);
      }
    };
    await check();
    // an error makes the bar taller, and the page then leaves more room for it
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.locator('#run-error')).not.toHaveText('');
    await expect
      .poll(() => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) - document.querySelector('.run-bar')!.getBoundingClientRect().height))
      .toBeCloseTo(0, 0);
    await check();
  });
});
