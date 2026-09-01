import { config as loadDotenv } from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, env } from 'prisma/config';

// O CLI do Prisma 7 não carrega `.env` automaticamente, e `npm -w <pkg>`
// roda com cwd = diretório do package. Sobe a árvore até a raiz do monorepo
// e carrega o `.env` mais próximo.
let dir = process.cwd();
for (let i = 0; i < 4; i++) {
  const candidate = path.join(dir, '.env');
  if (fs.existsSync(candidate)) {
    loadDotenv({ path: candidate });
    break;
  }
  const parent = path.dirname(dir);
  if (parent === dir) break;
  dir = parent;
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
