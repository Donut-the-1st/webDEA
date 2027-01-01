// The licence texts of legal.html, put in by vite.config.ts at build time (Node).
import fs from 'node:fs';
import path from 'node:path';

export interface Licence {
  /** The project or library, from the file's name. */
  name: string;
  text: string;
}

const read = (file: string): string => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');

/** webDEA's own licence, pyDEA's, then those of the libraries by name: every file of licenses/. */
export function readLicences(root: string): Licence[] {
  const folder = path.join(root, 'licenses');
  const bundled = fs
    .readdirSync(folder)
    .map((file) => ({ name: file.replace(/(-LICENSE)?\.txt$/, ''), text: read(path.join(folder, file)) }))
    .sort((a, b) => Number(b.name === 'pyDEA') - Number(a.name === 'pyDEA') || a.name.localeCompare(b.name, 'en'));
  return [{ name: 'webDEA', text: read(path.join(root, 'LICENSE')) }, ...bundled];
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeHtml = (text: string): string => text.replace(/[&<>"]/g, (character) => ENTITIES[character]!);

/** A heading and the text of each licence, as HTML. */
export function licenceSections(licences: Licence[]): string {
  return licences.map(({ name, text }) => `<h3>${escapeHtml(name)}</h3>\n<pre>${escapeHtml(text.replace(/\r\n?/g, '\n'))}</pre>`).join('\n');
}
