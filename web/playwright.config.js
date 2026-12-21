import { defineConfig, devices } from '@playwright/test'

// CI runs WebKit (closest available engine to iOS Safari) with an iPhone
// profile. Locally, PW_PROJECT=chrome uses an installed Chrome instead.
const projects = {
  webkit: { name: 'webkit-iphone', use: { ...devices['iPhone 15'] } },
  chromium: { name: 'chromium-iphone', use: { ...devices['iPhone 15'], browserName: 'chromium', defaultBrowserType: 'chromium' } },
  chrome: { name: 'chrome-iphone', use: { ...devices['iPhone 15'], browserName: 'chromium', defaultBrowserType: 'chromium', channel: 'chrome', isMobile: false } }
}
const base = process.env.BASE_PATH || '/osu-wave/'
const selected = (process.env.PW_PROJECT || 'webkit').split(',').map(k => projects[k])

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:4173' + base, serviceWorkers: 'allow' },
  projects: selected,
  webServer: {
    command: 'npx vite preview --port 4173 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:4173' + base,
    reuseExistingServer: !process.env.CI
  }
})
