// smartatende — ESLint flat config da raiz (packages TS puro, sem Next).
// O app Next tem config própria em apps/web/eslint.config.mjs, que
// estende ESTA base. `next lint` não existe no Next 16 — ESLint direto.
import prettier from 'eslint-config-prettier/flat';
import { globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default [
  globalIgnores([
    '**/node_modules/**',
    '**/.next/**',
    '**/.worker/**',
    '**/dist/**',
    '**/coverage/**',
    '**/playwright-report/**',
    '**/test-results/**',
    // Cliente Prisma gerado — não lintar código de gerador.
    'packages/database/src/generated/**',
  ]),
  ...tseslint.configs.recommended,
  prettier,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
];
