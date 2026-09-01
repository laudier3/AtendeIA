import { defineConfig } from '@playwright/test';

/**
 * E2E contra o servidor de produção local (`next start`, porta 3100 —
 * a 3000 desta máquina é de outro app). Em CI o webServer sobe o build;
 * localmente reutiliza um servidor já de pé, se houver.
 */
export default defineConfig({
  testDir: './specs',
  timeout: 30_000,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.APP_URL ?? 'http://localhost:3100',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run start --workspace @atendeia/web',
    url: 'http://localhost:3100/api/health',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
