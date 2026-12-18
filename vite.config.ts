import { defineConfig } from 'vite';

// GitHub Pages serves the site under /<repository>/; the deploy workflow sets
// BASE_PATH from the repository name. Locally the site is served from /.
export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  worker: { format: 'es' },
  build: { target: 'es2022' },
});
