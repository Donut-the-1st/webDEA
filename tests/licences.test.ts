/** The licence texts that the build puts into legal.html (scripts/licences.ts). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { licenceSections, readLicences } from '../scripts/licences.ts';

const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((folder) => fs.rmSync(folder, { recursive: true })));

/** A repository with a LICENSE and these files in licenses/. */
function repository(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webdea-licences-'));
  folders.push(root);
  fs.mkdirSync(path.join(root, 'licenses'));
  fs.writeFileSync(path.join(root, 'LICENSE'), 'our licence');
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(root, 'licenses', name), text);
  return root;
}

describe('the licences of legal.html', () => {
  test("webDEA's comes first, then pyDEA's, then the libraries' by name, each file by itself", () => {
    const root = repository({ 'write-excel-file-LICENSE.txt': 'w', 'HiGHS-LICENSE.txt': 'h', 'pyDEA-LICENSE.txt': 'p', 'fflate-LICENSE.txt': 'f', 'new-library.txt': 'n' });
    expect(readLicences(root)).toEqual([
      { name: 'webDEA', text: 'our licence' },
      { name: 'pyDEA', text: 'p' },
      { name: 'fflate', text: 'f' },
      { name: 'HiGHS', text: 'h' },
      { name: 'new-library', text: 'n' },
      { name: 'write-excel-file', text: 'w' },
    ]);
  });

  test("each has a heading, and its text and name are shown as they are, not as HTML", () => {
    expect(licenceSections([{ name: 'a&b', text: 'Copyright <me@example.com> & "others"\r\n<script>x</script>\r\n' }])).toBe(
      '<h3>a&amp;b</h3>\n<pre>Copyright &lt;me@example.com&gt; &amp; &quot;others&quot;\n&lt;script&gt;x&lt;/script&gt;\n</pre>',
    );
  });

  test('a byte order mark is not shown', () => {
    expect(readLicences(repository({ 'x-LICENSE.txt': '﻿MIT' }))[1]).toEqual({ name: 'x', text: 'MIT' });
  });
});
