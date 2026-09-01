import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Build standalone para o Dockerfile de produção (fase 12 ativa TLS etc.).
  output: 'standalone',
  // Monorepo: sem isso, o trace do standalone perde dependências hoisted
  // na raiz (Prisma client e demais workspaces).
  outputFileTracingRoot: path.join(__dirname, '../..'),
  // Dependências nativas/CJS que o Turbopack não deve empacotar.
  serverExternalPackages: ['pg', 'ioredis', '@prisma/client', '@prisma/adapter-pg'],
  // Packages internos em TypeScript (npm links) precisam ser transpilados.
  transpilePackages: [
    '@atendeia/config',
    '@atendeia/validation',
    '@atendeia/database',
    '@atendeia/ui',
  ],
};

export default nextConfig;
