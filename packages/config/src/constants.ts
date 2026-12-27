/**
 * Filas BullMQ do sistema.
 * Fase 1: fila de prova de vida do worker — processa um job recorrente e
 * grava o resultado no Redis, provando o pipeline de filas ponta a ponta.
 */
export const QUEUES = {
  healthPing: 'health-ping',
  emails: 'emails',
  emailsDlq: 'emails-dlq',
  whatsappReplies: 'whatsapp-replies',
  whatsappCampaigns: 'whatsapp-campaigns',
  whatsappCampaignSweep: 'whatsapp-campaign-sweep',
  evaluations: 'evaluations',
  precharts: 'precharts',
  commercial: 'commercial',
  commercialSweep: 'commercial-sweep',
  followUps: 'follow-ups',
  marketing: 'marketing',
  marketingSweep: 'marketing-sweep',
  appointmentReminders: 'appointment-reminders',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

/** Chave no Redis onde o worker grava o último ping processado. */
export const WORKER_HEALTH_KEY = 'worker:last-ping';
