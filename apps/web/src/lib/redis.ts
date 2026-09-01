import { Redis } from 'ioredis';

/**
 * Conexão Redis usada por filas (BullMQ) e endpoints.
 *
 * `maxRetriesPerRequest: null` é OBRIGATÓRIO para o BullMQ — com o valor
 * padrão, o worker trava ao reconectar após uma queda do Redis.
 */
export function createRedisConnection(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null });
}
