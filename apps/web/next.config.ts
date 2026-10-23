import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Build standalone para o Dockerfile de produção (fase 12 ativa TLS etc.).
  output: 'standalone',
  // Monorepo: sem isso, o trace do standalone perde dependências hoisted
  // na raiz (Prisma client e demais workspaces).
  outputFileTracingRoot: path.join(__dirname, '../..'),
  // Dependências nativas/CJS que o Turbopack não deve empacotar.
  // @node-rs/argon2 é binário nativo (.node): externo evita falha de
  // binding no dev e mantém o build com o arquivo nativo intacto.
  serverExternalPackages: [
    'pg',
    'ioredis',
    '@prisma/client',
    '@prisma/adapter-pg',
    '@node-rs/argon2',
  ],
  // Packages internos em TypeScript (npm links) precisam ser transpilados.
  transpilePackages: [
    '@smartatende/config',
    '@smartatende/validation',
    '@smartatende/database',
    '@smartatende/ui',
  ],
  // Upgrade guiado por agente: versão-alvo do `next upgrade --agent=security`.
  experimental: {
    agentUpgrade: 'security',
  },
};

export default nextConfig;
