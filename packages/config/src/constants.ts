/**
 * Filas BullMQ do sistema.
 * Fase 1: fila de prova de vida do worker — processa um job recorrente e
 * grava o resultado no Redis, provando o pipeline de filas ponta a ponta.
 */
export const QUEUES = {
  healthPing: 'health-ping',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

/** Chave no Redis onde o worker grava o último ping processado. */
export const WORKER_HEALTH_KEY = 'worker:last-ping';
