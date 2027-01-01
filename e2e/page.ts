/** What the browser tests of the page share. */
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

export async function open(page: Page): Promise<void> {
  await page.goto('./');
  await expect(page.locator('#status')).toHaveText('Ready.', { timeout: 60_000 });
}

/** Opens the Advanced options section, if it is closed. */
export async function openAdvanced(page: Page): Promise<void> {
  const section = page.locator('#advanced');
  if ((await section.getAttribute('open')) === null) await section.locator('summary').click();
}

/** Chooses an example in the list and loads it. A real click can't reach the button behind an open question: 'script' does. */
export async function chooseExample(page: Page, example: 'page181' | 'issue2' | 'book1', press: 'click' | 'script' = 'click'): Promise<void> {
  await page.locator('#sample').selectOption(example);
  const button = page.locator('#load-sample');
  if (press === 'click') await button.click();
  else await button.dispatchEvent('click');
}

export async function runAndWait(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#status')).toHaveText(/^Solved \d+ models? in/, { timeout: 90_000 });
}

export function csvFile(rows: string): { name: string; mimeType: string; buffer: Buffer } {
  return { name: 'data.csv', mimeType: 'text/csv', buffer: Buffer.from(rows) };
}

/** Pastes this text where the cursor is put, as the browser does; says whether the page handled it itself. */
export async function paste(page: Page, at: Locator, text: string): Promise<boolean> {
  await at.focus();
  return at.evaluate((element, copied) => {
    const data = new DataTransfer();
    data.setData('text/plain', copied);
    data.setData('text/html', '<table><tr><td>HTML</td></tr></table>');
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data });
    // not every browser takes the data of an event that a script makes
    if (event.clipboardData?.getData('text/plain') !== copied) {
      Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) => (type === 'text/plain' ? copied : 'HTML') } });
    }
    return !element.dispatchEvent(event);
  }, text);
}
