import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      {
        test: {
          name: 'unit',
          include: [
            'packages/**/*.test.ts',
            'packages/**/*.test.tsx',
            'apps/web/src/**/*.test.ts',
            'apps/web/src/**/*.test.tsx',
          ],
          // Explicito: sem isso, testes de deps transitivas dentro de
          // node_modules (ex.: @electric-sql do Prisma) entram na suíte.
          exclude: ['**/node_modules/**', '**/dist/**', '**/*.integration.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['**/*.integration.test.ts'],
          exclude: ['**/node_modules/**', '**/dist/**'],
          environment: 'node',
          globalSetup: './tests/global-setup.ts',
          testTimeout: 15000,
          hookTimeout: 15000,
        },
      },
      {
        // Segurança: o teste de isolamento de tenant (A nunca vê dado de B)
        // + suíte *.security.test.ts. Exige Postgres/Redis como a integração.
        test: {
          name: 'security',
          include: ['**/*.security.test.ts', '**/tenant-isolation.integration.test.ts'],
          exclude: ['**/node_modules/**', '**/dist/**'],
          environment: 'node',
          globalSetup: './tests/global-setup.ts',
          testTimeout: 15000,
          hookTimeout: 15000,
        },
      },
    ],
  },
});
