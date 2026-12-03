import { defineConfig, devices } from '@playwright/test';

const isCi = Boolean(process.env['CI']);
const useWindowsEdge = process.platform === 'win32' && !isCi && !process.env['PW_USE_CHROMIUM'];

export default defineConfig({
  testDir: './e2e',
  // 冷启动首次编译（vite 依赖预构建 + 首个用例 hydrate）在慢机器/CI 上可能超过 30s，
  // 首个用例曾因 page.goto 等 load 超时而失败；热启动后全套仅需约 15s。
  timeout: 60_000,
  expect: {
    timeout: 8_000,
  },
  fullyParallel: false,
  forbidOnly: isCi,
  retries: isCi ? 1 : 0,
  workers: 1,
  reporter: isCi ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: useWindowsEdge ? 'msedge' : 'chromium',
      use: useWindowsEdge
        ? { ...devices['Desktop Edge'], channel: 'msedge' }
        : { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'npx vite --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !isCi,
    timeout: 120_000,
  },
});
