import { defineConfig, devices } from '@playwright/test';

// The browser tests run against the production build served under the
// GitHub Pages base path, as the deployed site is, in the engines of Chrome
// and Edge (Chromium), Firefox and Safari (WebKit).
const port = 4173;

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  fullyParallel: true,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${port}/webDEA/`,
    trace: 'off',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command: `npm run build && npx vite preview --port ${port} --strictPort`,
    env: { BASE_PATH: '/webDEA/' },
    url: `http://localhost:${port}/webDEA/`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
