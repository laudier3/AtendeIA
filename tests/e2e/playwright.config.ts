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
  // Local: 1 worker serial. Com `next dev` (compila rotas sob demanda) +
  // Chrome do sistema numa máquina de 4 núcleos, 2+ workers travam uns aos
  // outros: a compilação de uma rota no worker B congela a página do
  // worker A por 10-20s e specs da página de login estouram o timeout de
  // 30s (auth:144 e dashboard:176 falhavam intermitentemente). Em CI o
  // `next start` é build de produção — segue o default (núcleos).
  workers: process.env.CI ? undefined : 1,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.APP_URL ?? 'http://localhost:3100',
    trace: 'retain-on-failure',
    // Esta máquina não tem os browsers baixados do Playwright — usa o
    // Chrome do sistema via `E2E_CHANNEL=chrome npm run test:e2e` (o CI
    // não define a variável e segue com o browser padrão do Playwright).
    channel: process.env.E2E_CHANNEL ? (process.env.E2E_CHANNEL as 'chrome') : undefined,
  },
  webServer: {
    // As variáveis habilitam a fixture de sites do e2e: a rota
    // /api/e2e/fixtures/site existe e o guard SSRF deixa o servidor
    // buscar 127.0.0.1/localhost (localhost só vale com E2E_FIXTURES=1).
    // Localmente o `next dev` precisa ser reiniciado com as MESMAS
    // variáveis (o reuseExistingServer reutiliza o servidor de pé).
    command:
      'E2E_FIXTURES=1 SITE_FETCH_ALLOWED_HOSTS=127.0.0.1,localhost npm run start --workspace @smartatende/web',
    url: 'http://localhost:3100/api/health',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
