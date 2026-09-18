import { loadEnvFile, parseEnv } from '@smartatende/config';
import { Redis } from 'ioredis';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Readiness: verifica as dependências REAIS (Postgres via Prisma, Redis
 * via ping). 200 se tudo ok, 503 com o detalhe do que está fora do ar.
 *
 * O client do Prisma lê DATABASE_URL no import — por isso o env é
 * carregado antes e o import é dinâmico (ordem garantida).
 */
export async function GET(): Promise<Response> {
  loadEnvFile();
  const env = parseEnv();

  let databaseOk = false;
  let redisOk = false;

  try {
    const { prisma } = await import('@smartatende/database');
    await prisma.$queryRaw`SELECT 1`;
    databaseOk = true;
  } catch (err) {
    console.error('[smartatende] ready: falha no banco:', err);
  }

  const redis = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    commandTimeout: 2000,
  });
  redis.on('error', () => {
    // tratado via try/catch do ping abaixo
  });
  try {
    await redis.ping();
    redisOk = true;
  } catch (err) {
    console.error('[smartatende] ready: falha no redis:', err);
  } finally {
    redis.disconnect();
  }

  const ok = databaseOk && redisOk;
  return NextResponse.json(
    {
      status: ok ? 'ok' : 'degraded',
      checks: { database: databaseOk, redis: redisOk },
      timestamp: new Date().toISOString(),
    },
    { status: ok ? 200 : 503 },
  );
}
