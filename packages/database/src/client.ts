import { PrismaClient } from './generated/client/client';
import { PrismaPg } from '@prisma/adapter-pg';

/**
 * Prisma 7 exige driver adapter. Singleton lazy por processo: o client só é
 * criado no PRIMEIRO acesso — assim o `next build` pode importar módulos
 * (coleta de configuração de rota) sem exigir banco no build.
 *
 * Quem usa o client em runtime (instrumentation do app, seed, worker,
 * testes) deve carregar o `.env` antes — ver `loadEnvFile` em @smartatende/config.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function createClient(): PrismaClient {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL não está definida. Carregue o .env antes de criar o client.');
  }
  const adapter = new PrismaPg({ connectionString: databaseUrl });
  return new PrismaClient({ adapter });
}

function getClient(): PrismaClient {
  globalForPrisma.prisma ??= createClient();
  return globalForPrisma.prisma;
}

/**
 * Proxy que encaminha todo acesso ao singleton real. Métodos são ligados
 * ao client (preserva `this` em `$extends`, transações etc.).
 */
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const client = getClient();
    const value = Reflect.get(client, prop, client);
    return typeof value === 'function' ? value.bind(client) : value;
  },
});
