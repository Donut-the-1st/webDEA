/** What the browser tests of the page share. */
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

export async function open(page: Page): Promise<void> {
  await page.goto('./');
  await expect(page.locator('#status')).toHaveText('Ready.', { timeout: 60_000 });
}

/** Opens the Advanced options section, if it is closed. */
export async function openAdvanced(page: Page): Promise<void> {
  const section = page.locator('#advanced');
  if ((await section.getAttribute('open')) === null) await section.locator('summary').click();
}

export async function runAndWait(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#status')).toHaveText(/^Solved \d+ models? in/, { timeout: 90_000 });
}

export function csvFile(rows: string): { name: string; mimeType: string; buffer: Buffer } {
  return { name: 'data.csv', mimeType: 'text/csv', buffer: Buffer.from(rows) };
}
