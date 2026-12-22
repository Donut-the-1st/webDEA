import { defineConfig, devices } from '@playwright/test';

// The browser tests run against the production build served under the
// GitHub Pages base path, as the deployed site is, in the engines of Chrome
// and Edge (Chromium), Firefox and Safari (WebKit). E2E_BASE_URL runs them
// against another copy of the site instead, such as the deployed one
// (E2E_BASE_URL=https://donut-the-1st.github.io/webDEA/), without a local server.
const port = 4173;
const external = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  fullyParallel: true,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: external ?? `http://localhost:${port}/webDEA/`,
    trace: 'off',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: external ? undefined : {
    command: `npm run build && npx vite preview --port ${port} --strictPort`,
    env: { BASE_PATH: '/webDEA/' },
    url: `http://localhost:${port}/webDEA/`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
