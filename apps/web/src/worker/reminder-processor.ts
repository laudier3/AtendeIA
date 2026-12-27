// ─── Processador da fila `appointment-reminders` ──────────────────
// Job recorrente (5 min) que envia lembretes de agendamento devidos.
// Idempotente pelos marcadores do agendamento — um tick falho é logado
// e o próximo cobre. Worker-safe: sem server-only/next/*.

import type { Job } from 'bullmq';

import { processDueReminders, type ReminderRunResult } from '@/lib/agenda/reminders';

export function createReminderProcessor() {
  return async function processReminderJob(_job: Job): Promise<ReminderRunResult> {
    return processDueReminders();
  };
}
