/**
 * Using the page with the keyboard, a screen reader or a small window
 * (Chromium, Firefox, WebKit): what loads, where the focus goes, what is in
 * view and what the status says.
 */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import writeXlsxFile from 'write-excel-file/universal-single-thread';
import { chooseExample, csvFile, open, openAdvanced, paste, runAndWait } from './page.ts';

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
    const box = page.getByLabel('Enter absolute weight restrictions:');
    // one that can't be read, and one about a column that isn't there
    await box.fill(`${HEADING} <= x\nNo_${HEADING} <= 1`);
    await page.getByRole('button', { name: 'Validate weight restrictions' }).click();
    await expect(page.locator('ul.errors li')).toHaveCount(2);
    await expect(page.locator('ul.errors')).toContainText([HEADING, '', '']);
    expect(await pageWidth(page)).toBeLessThanOrEqual(320);
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.locator('#run-error')).toContainText(HEADING);
    expect(await pageWidth(page)).toBeLessThanOrEqual(320);
    await box.fill('');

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

  test('other names and values of the user without spaces do not widen the page or a dialog', async ({ page }) => {
    const fits = async (selector: string) => {
      expect(await page.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
      expect(await pageWidth(page)).toBeLessThanOrEqual(320);
    };
    // the categorical variable, under Advanced options
    await page.locator('#data-file').setInputFiles(csvFile(`DMU,${HEADING},O\nA,1,3\nB,4,1\n`));
    await expect(status(page)).toHaveText(/^Loaded data\.csv/);
    await page.getByRole('combobox', { name: `Use ${HEADING} as` }).selectOption('Categorical');
    await openAdvanced(page);
    await expect(page.locator('#categorical')).toHaveText(HEADING);
    await fits('#panel-params');
    // names of a parameters file that the data doesn't have
    await page.locator('#params-file').setInputFiles({ name: `${HEADING}.txt`, mimeType: 'text/plain', buffer: Buffer.from(`<DATA_FILE> {data.csv}\n<INPUT_CATEGORIES> {No_${HEADING}}\n<OUTPUT_CATEGORIES> {O}\n`) });
    await expect(page.locator('#messages')).toContainText(`No_${HEADING}`);
    await fits('#messages');
    // the questions
    await paste(page, page.locator('#dmu-header'), `${HEADING}\t\t\nDMU\tI\tO\nA\t1\t2\n`);
    await expect(page.locator('#title-question')).toContainText(HEADING);
    await fits('#title-dialog');
    await page.locator('#title-dialog').getByRole('button', { name: 'Cancel' }).click();
    await paste(page, page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]'), `0,${'1'.repeat(60)}\t1.5\n`);
    // the answers show the value
    await expect(page.locator('#decimal-comma')).toContainText('1'.repeat(60));
    await fits('#decimal-dialog');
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

test.describe('the focus around a run', () => {
  const runButton = (page: Page) => page.getByRole('button', { name: 'Run', exact: true });
  const cancelButton = (page: Page) => page.locator('#cancel');
  const resultTab = (page: Page) => page.locator('#solution-view').getByRole('tab', { name: 'Efficiency', exact: true });
  const errorText = (page: Page) => page.locator('#run-error .run-error-text');
  const firstCell = (page: Page) => page.locator('input[data-kind="cell"][data-row="0"][data-column="0"]');

  /** Opens the page with data. A run waits for the solver until the function that this returns is called. */
  async function openWithSolverHeld(page: Page): Promise<(answer: 'solve' | 'fail') => void> {
    let answer!: (answer: 'solve' | 'fail') => void;
    const answered = new Promise<'solve' | 'fail'>((resolve) => (answer = resolve));
    await page.route(/solver\.worker.*\.js/, async (route) => ((await answered) === 'solve' ? route.continue() : route.abort()));
    await page.goto('./');
    await page.locator('#sample').waitFor();
    await chooseExample(page, 'page181');
    await expect(status(page)).toHaveText(/^Loaded the example Hospitals/);
    return answer;
  }

  /** Presses Run with the keyboard, and waits until the run is going on. */
  async function pressRun(page: Page): Promise<void> {
    await runButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(cancelButton(page)).toBeFocused();
    await expect(runButton(page)).toBeDisabled();
  }

  /** Cancel takes no key in the first half second after the focus moved to it. */
  const cancelIsReady = (page: Page) => page.waitForTimeout(600);

  const solved = (page: Page) => expect(status(page)).toHaveText(/^Solved 1 model in/, { timeout: 90_000 });

  test('Run moves it to Cancel, and the end of the run to the open result tab', async ({ page }) => {
    const answer = await openWithSolverHeld(page);
    await pressRun(page);
    answer('solve');
    await solved(page);
    await expect(resultTab(page)).toBeFocused();
    // the keys of the tabs work from there
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#solution-view').getByRole('tab', { name: 'Peers', exact: true })).toBeFocused();
  });

  test('a run started with the mouse moves it too', async ({ page }) => {
    const answer = await openWithSolverHeld(page);
    await runButton(page).click();
    await expect(cancelButton(page)).toBeFocused();
    answer('solve');
    await solved(page);
    await expect(resultTab(page)).toBeFocused();
  });

  test('Cancel moves it to Run, and Run can be pressed again at once', async ({ page }) => {
    const answer = await openWithSolverHeld(page);
    await pressRun(page);
    await cancelIsReady(page);
    await page.keyboard.press('Enter');
    await expect(status(page)).toHaveText('Cancelled.');
    await expect(runButton(page)).toBeFocused();
    await expect(cancelButton(page)).toBeDisabled();
    await page.keyboard.press('Enter');
    await expect(cancelButton(page)).toBeFocused();
    await cancelButton(page).click();
    await expect(runButton(page)).toBeFocused();
    await runButton(page).click();
    answer('solve');
    await solved(page);
    await expect(resultTab(page)).toBeFocused();
  });

  test('a key held down on Run does not cancel the run it starts', async ({ page }) => {
    const answer = await openWithSolverHeld(page);
    await runButton(page).focus();
    await page.keyboard.down('Enter');
    await expect(cancelButton(page)).toBeFocused();
    // the repeats of a key that is held
    for (let i = 0; i < 3; i++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(status(page)).not.toHaveText('Cancelled.');
    await expect(cancelButton(page)).toBeFocused();
    answer('solve');
    await solved(page);
  });

  for (const [when, cell, error] of [
    ['the page finds before it starts', 'x', /^Error: DMU <A> has <x> for category <I1>/],
    ['the solver finds at once', '1', 'Error: Both input and output categories must be specified'],
  ] as const) {
    test(`an error that ${when} gets it`, async ({ page }) => {
      await open(page);
      await page.locator('#data-file').setInputFiles(csvFile('DMU,I1,O1\nA,1,3\nB,4,1\n'));
      await page.getByRole('combobox', { name: 'Use I1 as' }).selectOption('Input');
      await firstCell(page).fill(cell);
      await runButton(page).focus();
      await page.keyboard.press('Enter');
      await expect(errorText(page)).toHaveText(error);
      await expect(errorText(page)).toBeFocused();
      // closing it goes back to Run
      await page.locator('#run-error').getByRole('button', { name: 'Dismiss error' }).press('Enter');
      await expect(runButton(page)).toBeFocused();
    });
  }

  for (const key of ['Enter', 'Space']) {
    test(`pressing ${key} twice on Run does not cancel the run, and later ${key} does`, async ({ page }) => {
      const answer = await openWithSolverHeld(page);
      await runButton(page).focus();
      await page.keyboard.press(key);
      await page.keyboard.press(key);
      await expect(cancelButton(page)).toBeFocused();
      await expect(runButton(page)).toBeDisabled();
      await expect(status(page)).toHaveText('Solving…');
      await cancelIsReady(page);
      await page.keyboard.press(key);
      await expect(status(page)).toHaveText('Cancelled.');
      await expect(runButton(page)).toBeFocused();
      // the mouse works at once
      await page.keyboard.press(key);
      await cancelButton(page).click();
      await expect(status(page)).toHaveText('Cancelled.');
      await expect(runButton(page)).toBeEnabled();
      answer('solve');
    });
  }

  for (const [what, dialog, open, back] of [
    ['Save data as', '#save-dialog', async (page) => {
      await page.locator('#data-save-as').focus();
      await page.keyboard.press('Enter');
    }, '#data-save-as'],
    ['the question about a title', '#title-dialog', (page) => paste(page, page.locator('#dmu-header'), 'Survey\t\t\nDMU\tI\tO\nA\t1\t2\n'), '#dmu-header'],
    ['the question about the decimal mark', '#decimal-dialog', (page) => paste(page, firstCell(page), '1,234\t5\n'), 'input[data-kind="cell"][data-row="0"][data-column="0"]'],
  ] as [string, string, (page: Page) => Promise<unknown>, string][]) {
    test(`a run that ends during ${what} leaves the Data tab open, and the focus goes back there`, async ({ page }) => {
      const answer = await openWithSolverHeld(page);
      await pressRun(page);
      await open(page);
      await expect(page.locator(dialog)).toBeVisible();
      answer('solve');
      await solved(page);
      await expect(page.locator('#tab-solution')).toHaveText('Solution*');
      await expect(page.locator('#panel-data')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator(dialog)).toBeHidden();
      await expect(page.locator(back)).toBeFocused();
    });
  }

  test('a file chosen during a run asks for its sheet on the Data tab, also if the browser did not focus the button', async ({ page }) => {
    const answer = await openWithSolverHeld(page);
    await pressRun(page);
    const sheet = (name: string) => ({ sheet: name, data: [[{ value: 'DMU' }, { value: 'I' }], [{ value: 'A' }, { value: 1 }]] });
    const buffer = Buffer.from(await writeXlsxFile([sheet('One'), sheet('Two')]).toArrayBuffer());
    // as after a click in WebKit
    await cancelButton(page).evaluate((button) => button.blur());
    await page.locator('#data-file').setInputFiles({ name: 'two.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer });
    answer('solve');
    await expect(page.locator('#sheet-dialog')).toBeVisible({ timeout: 90_000 });
    await expect(page.locator('#panel-data')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#data-file')).toBeFocused();
  });

  test('a second run opens the result tab again that had the focus, if the new results have it', async ({ page }) => {
    await open(page);
    await chooseExample(page, 'page181');
    await expect(status(page)).toHaveText(/^Loaded the example Hospitals/);
    await openAdvanced(page);
    await page.locator('input[value="PEEL_THE_ONION"]').check();
    await runAndWait(page);
    const tab = (name: string) => page.locator('#solution-view').getByRole('tab', { name, exact: true });
    const runAgainWithFocusOn = async (name: string) => {
      await tab(name).click();
      // a marker, which goes when the results are drawn again
      await page.locator('#solution-view > *').first().evaluate((element) => element.setAttribute('data-old', ''));
      await runButton(page).click();
      await tab(name).focus();
      await expect(page.locator('[data-old]')).toHaveCount(0, { timeout: 90_000 });
      await solved(page);
    };
    // slow enough to move the focus during the run
    await page.evaluate(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (this: Worker, ...message: unknown[]) {
        setTimeout(() => (post as (...a: unknown[]) => void).apply(this, message), 1000);
      } as typeof post;
    });
    await runAgainWithFocusOn('Targets');
    await expect(tab('Targets')).toBeFocused();
    await expect(tab('Targets')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('region', { name: 'Targets' })).toBeVisible();
    await expect(tab('Efficiency')).toHaveAttribute('tabindex', '-1');
    // the table on the open tab is the one that is copied
    await expect(page.locator('#solution-view [role="tabpanel"]:visible')).toHaveCount(1);
    await page.locator('input[value="PEEL_THE_ONION"]').uncheck();
    await runAgainWithFocusOn('Onion rank');
    await expect(tab('Onion rank')).toHaveCount(0);
    await expect(tab('Efficiency')).toBeFocused();
  });

  test('a run that fails moves it to the error', async ({ page }) => {
    const answer = await openWithSolverHeld(page);
    await pressRun(page);
    answer('fail');
    await expect(errorText(page)).toContainText('The run failed');
    await expect(errorText(page)).toBeFocused();
    await expect(runButton(page)).toBeEnabled();
  });

  for (const [end, answered] of [['a run that ends', 'solve'], ['a run that fails', 'fail']] as const) {
    test(`${end} leaves it in a settings box where the user is typing`, async ({ page }) => {
      const answer = await openWithSolverHeld(page);
      await openAdvanced(page);
      await pressRun(page);
      await page.locator('#tolerance').focus();
      answer(answered);
      if (answered === 'solve') await solved(page);
      else await expect(errorText(page)).toContainText('The run failed');
      await expect(runButton(page)).toBeEnabled();
      await expect(page.locator('#tolerance')).toBeFocused();
    });

    test(`${end} leaves it in a cell where the user is typing`, async ({ page }) => {
      const answer = await openWithSolverHeld(page);
      await pressRun(page);
      await firstCell(page).fill('12');
      answer(answered);
      if (answered === 'solve') await solved(page);
      else await expect(errorText(page)).toContainText('The run failed');
      await expect(runButton(page)).toBeEnabled();
      await expect(firstCell(page)).toBeFocused();
      await page.keyboard.type('3');
      await expect(firstCell(page)).toHaveValue('123');
      if (answered === 'solve') await expect(page.locator('#tab-solution')).toHaveText('Solution*');
    });
  }

  test('a cancelled run leaves it where the user moved it', async ({ page }) => {
    await openWithSolverHeld(page);
    await pressRun(page);
    await page.getByRole('tab', { name: 'Weights editor' }).focus();
    // pressed by a script: a click would move the focus
    await cancelButton(page).dispatchEvent('click');
    await expect(status(page)).toHaveText('Cancelled.');
    await expect(runButton(page)).toBeEnabled();
    await expect(page.getByRole('tab', { name: 'Weights editor' })).toBeFocused();
  });
});

test('a cell that gets the focus is not behind the fixed headings of the table', async ({ page }) => {
  await open(page);
  await page.locator('#data-file').setInputFiles(csvFile(`DMU,I,O\n${Array.from({ length: 50 }, (_, i) => `D${i},1,2`).join('\n')}\n`));
  await expect(status(page)).toHaveText('Loaded data.csv: 50 DMUs.');
  const box = page.locator('#data-table-wrap');
  const cellInput = (row: number, column: number) => page.locator(`input[data-kind="cell"][data-row="${row}"][data-column="${column}"]`);
  /** How far the focused cell is above the lower edge of the headings; 0 or less if it is in view. */
  const hidden = () => page.evaluate(() => document.querySelector('table.data thead')!.getBoundingClientRect().bottom - document.activeElement!.getBoundingClientRect().top);
  const goUp = async () => {
    // the page measures the headings just after they changed
    await expect.poll(() => box.evaluate((element) => parseFloat(getComputedStyle(element).scrollPaddingTop) - element.querySelector('thead')!.getBoundingClientRect().height)).toBeGreaterThan(0);
    // from a cell right below the headings
    await cellInput(40, 0).focus();
    await box.evaluate((element, target) => {
      const row = element.querySelector(`input[data-row="${target}"]`)!.closest('tr')!;
      element.scrollTop += row.getBoundingClientRect().top - element.querySelector('thead')!.getBoundingClientRect().bottom;
    }, 20);
    await cellInput(20, 0).focus();
    for (const key of ['ArrowUp', 'ArrowUp', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'ArrowUp']) {
      await page.keyboard.press(key);
      await expect.poll(hidden, { message: key }).toBeLessThanOrEqual(0);
    }
    // two rows by arrow, one by the four tabs, and one more
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.row)).toBe('16');
  };
  await goUp();
  // the headings get taller: boxes to select columns, and a column that can't be used
  await page.locator('#modify-table > summary').click();
  await cellInput(0, 1).fill('x');
  await expect(box).toContainText("Can't use: check its cells");
  await goUp();
});

test.describe('a column that becomes unusable', () => {
  /** Read out by a screen reader, and not shown: the note above the column is. */
  const columnStatus = (page: Page) => page.locator('#column-status');

  const cellInput = (page: Page, row: number, column: number) => page.locator(`input[data-kind="cell"][data-row="${row}"][data-column="${column}"]`);

  /** Loads data, and keeps a list of what is written in the columns' status from then on. */
  async function load(page: Page): Promise<() => Promise<string[]>> {
    await open(page);
    await page.locator('#data-file').setInputFiles(csvFile('DMU,Staff,Beds,Patients\nA,20,15,10\nB,19,13,15\n'));
    await expect(status(page)).toHaveText('Loaded data.csv: 2 DMUs.');
    await expect(columnStatus(page)).toHaveRole('status');
    await columnStatus(page).evaluate((element) => {
      const written: string[] = [];
      Object.assign(window, { written });
      new MutationObserver(() => written.push(element.textContent)).observe(element, { childList: true, characterData: true, subtree: true });
    });
    return () => page.evaluate(() => (window as unknown as { written: string[] }).written);
  }

  test('the status says so once, and again only after it was usable', async ({ page }) => {
    const written = await load(page);
    const unusable = "Column Beds can't be used: check its cells.";
    await cellInput(page, 0, 1).fill('x');
    await expect(columnStatus(page)).toHaveText(unusable);
    await cellInput(page, 0, 1).fill('-5');
    await cellInput(page, 1, 1).fill('y');
    expect(await written()).toEqual([unusable]);
    // it is not true any more
    await cellInput(page, 0, 1).fill('5');
    expect(await written()).toEqual([unusable]);
    await cellInput(page, 1, 1).fill('6');
    await expect(columnStatus(page)).toHaveText('');
    await cellInput(page, 1, 1).fill('y');
    await expect(columnStatus(page)).toHaveText(unusable);
    expect(await written()).toEqual([unusable, '', unusable]);
  });

  test('a chosen column stops the run', async ({ page }) => {
    const written = await load(page);
    await page.getByRole('combobox', { name: 'Use Beds as' }).selectOption('Input');
    await cellInput(page, 0, 1).fill('x');
    await expect(columnStatus(page)).toHaveText('Column Beds stops the run: check its cells.');
    await cellInput(page, 0, 1).fill('y');
    expect(await written()).toEqual(['Column Beds stops the run: check its cells.']);
  });

  test('renaming the column repeats nothing, and the message goes when the column is not used any more', async ({ page }) => {
    const written = await load(page);
    await page.getByRole('combobox', { name: 'Use Beds as' }).selectOption('Input');
    await cellInput(page, 0, 1).fill('x');
    const stops = 'Column Beds stops the run: check its cells.';
    await expect(columnStatus(page)).toHaveText(stops);
    const heading = page.locator('input[data-kind="header"][data-column="1"]');
    await heading.press('End');
    await heading.pressSequentially(' in use');
    expect(await written()).toEqual([stops]);
    await page.getByRole('combobox', { name: 'Use Beds in use as' }).selectOption('Not used');
    expect(await written()).toEqual([stops, '']);
  });

  test('a heading that can\'t be used is named by its column\'s letter', async ({ page }) => {
    const written = await load(page);
    const heading = page.locator('input[data-kind="header"][data-column="1"]');
    await heading.fill('');
    await heading.pressSequentially('12');
    await expect(columnStatus(page)).toHaveText("Column C can't be used: check its name.");
    await heading.press('End');
    await heading.pressSequentially(' beds');
    await expect(columnStatus(page)).toHaveText('');
    // one message while the number was typed, not one for each key
    expect((await written()).filter((text) => text.includes('check its name'))).toHaveLength(1);
  });

  test('a paste says it once for all its columns, chosen ones first', async ({ page }) => {
    const written = await load(page);
    await page.getByRole('combobox', { name: 'Use Staff as' }).selectOption('Input');
    await paste(page, cellInput(page, 0, 0), 'x\ty\tz\nx\ty\tz\n');
    const text = "Column Staff stops the run: check its cells. Columns Beds and Patients can't be used: check their cells.";
    await expect(columnStatus(page)).toHaveText(text);
    // the same again is no change
    await paste(page, cellInput(page, 0, 0), 'a\tb\tc\n');
    expect(await written()).toEqual([text]);
    await page.locator('#paste-message').getByRole('button', { name: 'Undo' }).click();
    await paste(page, cellInput(page, 0, 0), '1\t2\t3\n4\t5\t6\n');
    await expect(columnStatus(page)).toHaveText('');
    expect(await written()).toEqual([text, '']);
  });

  test('a paste over many columns names three, and Undo takes the message away', async ({ page }) => {
    await load(page);
    await paste(page, cellInput(page, 0, 0), `${Array(6).fill('x').join('\t')}\n`);
    await expect(columnStatus(page)).toHaveText("Columns Staff, Beds, Patients and 3 more can't be used: check their cells.");
    await page.locator('#paste-message').getByRole('button', { name: 'Undo' }).click();
    await expect(columnStatus(page)).toHaveText('');
  });

  test('pasted headings are named by their columns\' letters', async ({ page }) => {
    await load(page);
    await page.getByRole('combobox', { name: 'Use Staff as' }).selectOption('Input');
    await page.getByRole('combobox', { name: 'Use Beds as' }).selectOption('Input');
    await paste(page, page.locator('input[data-kind="header"][data-column="0"]'), '1\t2\t3\n');
    await expect(columnStatus(page)).toHaveText("Columns B and C stop the run: check their names. Column D can't be used: check its name.");
  });

  test('a whole table that is pasted says nothing of its columns', async ({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept());
    const written = await load(page);
    await paste(page, page.locator('#dmu-header'), 'DMU\tStaff\tBeds\nA\tx\ty\nB\t1\t2\n');
    await expect(page.locator('#paste-message')).toContainText('Pasted');
    expect(await written()).toEqual([]);
  });

  test('the message goes with its column', async ({ page }) => {
    await load(page);
    await cellInput(page, 0, 1).fill('x');
    await cellInput(page, 0, 2).fill('y');
    await cellInput(page, 0, 1).fill('1');
    await cellInput(page, 0, 1).fill('x');
    await expect(columnStatus(page)).toHaveText("Column Beds can't be used: check its cells.");
    await page.locator('#modify-table > summary').click();
    await page.locator('input[data-kind="select-column"][data-column="1"]').check();
    await page.getByRole('button', { name: 'Remove selected columns' }).click();
    // Patients, which has the same problem, is in its place
    await expect(page.locator('input[data-kind="header"][data-column="1"]')).toHaveValue('Patients');
    await expect(columnStatus(page)).toHaveText('');
  });

  test('a load or a new column says nothing of its columns', async ({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept());
    const written = await load(page);
    await page.locator('#data-file').setInputFiles(csvFile('DMU,Staff,Beds\nA,x,y\nB,1,2\n'));
    await expect(page.locator('input[data-kind="header"]')).toHaveCount(2);
    await page.locator('#modify-table > summary').click();
    await page.getByRole('button', { name: 'Add columns' }).click();
    await page.locator('input[data-kind="header"][data-column="2"]').pressSequentially('Cost');
    await cellInput(page, 0, 2).fill('5');
    expect(await written()).toEqual([]);
    // what was said of a column goes with its data, also if the new column has the same problem
    await cellInput(page, 1, 1).fill('');
    await cellInput(page, 1, 2).fill('z');
    await expect(columnStatus(page)).toHaveText("Column Cost can't be used: check its cells.");
    await page.locator('#data-file').setInputFiles(csvFile('DMU,A,B,C\nA,1,1,x\nB,1,2,1\n'));
    await expect(columnStatus(page)).toHaveText('');
  });
});

test.describe('the page of licences and privacy', () => {
  for (const [width, colorScheme] of [[320, 'light'], [1280, 'dark']] as const) {
    test(`at ${width} pixels in ${colorScheme} colours it has a language, a title and headings, and doesn't scroll sideways`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await page.emulateMedia({ colorScheme });
      await page.goto('./legal.html');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(page).toHaveTitle('Copyright, licences and privacy – webDEA');
      await expect(page.getByRole('main')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(['Copyright, licences and privacy']);
      await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Privacy', 'Copyright and licences']);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      // the licence texts wrap
      expect(await page.locator('pre').evaluateAll((texts) => texts.filter((text) => text.scrollWidth > text.clientWidth).length)).toBe(0);
      const background = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
      expect(background).toBe(colorScheme === 'dark' ? 'rgb(13, 17, 23)' : 'rgb(255, 255, 255)');
    });
  }
});
