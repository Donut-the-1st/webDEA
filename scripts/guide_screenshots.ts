/**
 * Makes the pictures of the guide (help.html) from the real page with the
 * Hospitals example: public/guide/data.png, settings.png, efficiency.png and
 * peers.png. Run it again when the page looks different:
 *
 *   npm run guide
 *
 * It needs Playwright's Chromium (see CLAUDE.md; with browsers installed in
 * the project, set PLAYWRIGHT_BROWSERS_PATH=0). It builds the site into a
 * temporary folder, serves it on a free port, and stops that server at the
 * end. Then look at the pictures, and if their size has changed, change the
 * width and height in help.html (a browser test compares them).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { build, preview } from 'vite';

const root = path.resolve(import.meta.dirname, '..');
const pictures = path.join(root, 'public', 'guide');
const MARGIN = 8;

/** Saves the smallest part of the page that has all these in it. */
async function save(page: Page, name: string, ...parts: Locator[]): Promise<void> {
  const boxes = await Promise.all(parts.map((part) => part.boundingBox()));
  const found = boxes.filter((box) => box !== null);
  if (found.length < parts.length) throw new Error(`${name}: a part of the page is not visible`);
  const x = Math.floor(Math.min(...found.map((box) => box.x))) - MARGIN;
  const y = Math.floor(Math.min(...found.map((box) => box.y))) - MARGIN;
  const width = Math.ceil(Math.max(...found.map((box) => box.x + box.width))) + MARGIN - x;
  const height = Math.ceil(Math.max(...found.map((box) => box.y + box.height))) + MARGIN - y;
  // no ring around what has the focus, and no colour under the mouse
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(0, 0);
  await page.screenshot({ path: path.join(pictures, `${name}.png`), clip: { x, y, width, height } });
  console.log(`public/guide/${name}.png: ${width} x ${height}`);
}

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webdea-guide-'));
try {
  await build({ root, build: { outDir, emptyOutDir: true }, logLevel: 'warn' });
  const browser = await chromium.launch();
  const server = await preview({ root, build: { outDir }, preview: { host: '127.0.0.1', port: 0 }, logLevel: 'warn' });
  try {
    const address = server.resolvedUrls?.local[0];
    if (!address) throw new Error('The preview server has no address');
    // high enough that the Run bar covers nothing
    const page = await browser.newPage({ viewport: { width: 1280, height: 1400 }, deviceScaleFactor: 2, colorScheme: 'light' });
    await page.goto(address);
    const status = page.locator('#status');
    await status.filter({ hasText: /^Ready\.$/ }).waitFor();
    await page.getByRole('button', { name: 'Load example', exact: true }).click();
    await status.filter({ hasText: /^Loaded the example/ }).waitFor();
    await page.getByRole('checkbox', { name: 'CRS: Constant' }).check();
    fs.mkdirSync(pictures, { recursive: true });

    const rows = page.locator('#data-table-wrap tbody tr');
    await save(page, 'data', page.locator('#panel-data .toolbar').first(), rows.nth(4));
    await save(page, 'settings', page.locator('.model-columns'), page.locator('#advanced'));

    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await status.filter({ hasText: /^Solved 2 models/ }).waitFor();
    const open = page.locator('#solution-view [role="tabpanel"]:not([hidden])');
    const tabs = page.locator('#solution-view [role="tablist"]');
    await save(page, 'efficiency', page.locator('#panel-solution .toolbar'), open.locator('.table-wrap'));
    await tabs.getByRole('tab', { name: 'Peers', exact: true }).click();
    // down to the peers of H4
    await save(page, 'peers', open.locator('fieldset label').first(), open.locator('fieldset label').last(), tabs.getByRole('tab', { name: 'Peers', exact: true }), open.locator('tbody tr').nth(5));
  } finally {
    await browser.close();
    await server.close();
  }
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
