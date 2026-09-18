import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Mesmo alias de tsconfig do apps/web, para que libs server-side
  // (que importam '@/...') possam ser testadas fora do bundler do Next.
  // process.cwd() (não import.meta.url): o config é carregado via loader
  // nativo como CJS, onde import.meta.url não resolve para este arquivo.
  resolve: {
    alias: {
      '@': resolve(process.cwd(), 'apps/web/src'),
    },
  },
  test: {
    passWithNoTests: true,
    projects: [
      {
        test: {
          name: 'unit',
          // Mesmo alias de tsconfig do apps/web, para que libs server-side
          // (que importam '@/...') possam ser testadas fora do bundler do
          // Next. Declarado POR PROJETO: em modo projects o alias do
          // config raiz não chega aos runners (vitest 4).
          alias: {
            '@': resolve(process.cwd(), 'apps/web/src'),
          },
          include: [
            'packages/**/*.test.ts',
            'packages/**/*.test.tsx',
            'apps/web/src/**/*.test.ts',
            'apps/web/src/**/*.test.tsx',
          ],
          // Explicito: sem isso, testes de deps transitivas dentro de
          // node_modules (ex.: @electric-sql do Prisma) entram na suíte.
          // *.security.test.ts roda só no projeto security (exige banco +
          // globalSetup); aqui ficam apenas libs puras, sem rede/banco.
          exclude: [
            '**/node_modules/**',
            '**/dist/**',
            // O build do Next copia apps/web/src inteiro (testes inclusos)
            // para .next/standalone — sem o exclude, a suíte roda cada
            // teste de banco DUAS vezes em paralelo e colide em unique.
            '**/.next/**',
            '**/*.integration.test.ts',
            '**/*.security.test.ts',
          ],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          alias: {
            '@': resolve(process.cwd(), 'apps/web/src'),
          },
          include: ['**/*.integration.test.ts'],
          exclude: ['**/node_modules/**', '**/dist/**', '**/.next/**'],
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
          alias: {
            '@': resolve(process.cwd(), 'apps/web/src'),
          },
          include: ['**/*.security.test.ts', '**/tenant-isolation.integration.test.ts'],
          exclude: ['**/node_modules/**', '**/dist/**', '**/.next/**'],
          environment: 'node',
          globalSetup: './tests/global-setup.ts',
          testTimeout: 15000,
          hookTimeout: 15000,
        },
      },
    ],
  },
});
