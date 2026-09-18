import { loadEnvFile, parseEnv } from '@smartatende/config';
import pg from 'pg';
import Redis from 'ioredis';

/**
 * Global setup dos testes de integração: exige Postgres e Redis de pé
 * (docker compose) e falha com mensagem clara se algum estiver fora.
 */
export default async function globalSetup(): Promise<void> {
  loadEnvFile();
  const env = parseEnv();

  const dbUrl = new URL(env.DATABASE_URL);
  const client = new pg.Client({
    host: dbUrl.hostname,
    port: Number(dbUrl.port || 5432),
    user: decodeURIComponent(dbUrl.username),
    password: decodeURIComponent(dbUrl.password),
    database: dbUrl.pathname.replace(/^\//, ''),
  });

  try {
    await client.connect();
    await client.query('SELECT 1');
  } catch (error) {
    throw new Error(
      'Postgres não está acessível para os testes de integração. ' +
        `Suba os serviços com "npm run docker:up" e rode "npm run db:migrate". Causa: ${String(error)}`,
    );
  } finally {
    await client.end().catch(() => undefined);
  }

  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
  try {
    await redis.ping();
  } catch (error) {
    throw new Error(
      'Redis não está acessível para os testes de integração. ' +
        `Suba os serviços com "npm run docker:up". Causa: ${String(error)}`,
    );
  } finally {
    redis.disconnect();
  }
}
