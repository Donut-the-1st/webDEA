import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import { licenceSections, readLicences } from './scripts/licences.ts';
import { buildInfo } from './src/version.ts';

/** The checkout's commit. A downloaded zip has no .git, and git would then look in the folders above. */
function gitHead(): string {
  if (!existsSync(path.join(import.meta.dirname, '.git'))) throw new Error('not a git checkout');
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: import.meta.dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

/** Puts the licence texts into legal.html, so that it needs no JavaScript, also under `npm run dev`. */
const licences: Plugin = {
  name: 'webdea-licences',
  transformIndexHtml: {
    order: 'pre',
    // a function, so that a "$" in a licence is only a "$"
    handler: (html) => html.replace('<!-- licences -->', () => licenceSections(readLicences(import.meta.dirname))),
  },
};

// GitHub Pages serves the site under /<repository>/; the deploy workflow sets
// BASE_PATH from the repository name. Locally the site is served from /.
export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  worker: { format: 'es' },
  define: { __BUILD__: JSON.stringify(buildInfo(new Date(), process.env.GITHUB_SHA, gitHead)) },
  plugins: [licences],
  build: {
    target: 'es2022',
    rolldownOptions: {
      input: { index: path.join(import.meta.dirname, 'index.html'), legal: path.join(import.meta.dirname, 'legal.html') },
    },
  },
});
