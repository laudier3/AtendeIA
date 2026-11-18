// ─── Etapas do funil comercial (Inteligência Comercial, nov/2026) ───
// Transições SEMPRE auditadas em ContactStageEvent; o snapshot em
// Contact.commercialStage é derivado — esta tabela é a fonte de verdade.
// Worker-safe (sem server-only/next/*): usado pelo sweep e pelas actions.

import { prisma } from '@smartatende/database';

export type ContactStageKey =
  | 'NEW'
  | 'QUALIFYING'
  | 'INTERESTED'
  | 'NEGOTIATING'
  | 'CLIENT'
  | 'INACTIVE'
  | 'RECOVERABLE'
  | 'LOST';

export type TemperatureKey = 'HOT' | 'WARM' | 'COLD';

/** Etapas que ainda são "oportunidade comercial viva". */
export const ACTIVE_OPPORTUNITY_STAGES: ContactStageKey[] = [
  'INTERESTED',
  'NEGOTIATING',
  'RECOVERABLE',
];

/**
 * Aplica UMA transição de etapa: grava o evento e atualiza o snapshot de
 * forma atômica. Etapa igual à atual → no-op (sem evento duplicado).
 * Virar CLIENTE também converte o tipo LEAD → CLIENT (conversão automática
 * — a primeira do sistema; até aqui só o formulário manual mudava o tipo).
 * Idempotente por natureza (evento + snapshot na mesma transação).
 */
export async function transitionContactStage(input: {
  tenantId: string;
  contactId: string;
  toStage: ContactStageKey;
  reason: string;
  actor?: string;
}): Promise<{ changed: boolean }> {
  const contact = await prisma.contact.findFirst({
    where: { id: input.contactId, tenantId: input.tenantId },
    select: { id: true, commercialStage: true, type: true },
  });
  if (!contact) throw new Error('Contato não encontrado.');
  if (contact.commercialStage === input.toStage) return { changed: false };

  await prisma.$transaction([
    prisma.contactStageEvent.create({
      data: {
        tenantId: input.tenantId,
        contactId: input.contactId,
        fromStage: contact.commercialStage,
        toStage: input.toStage,
        reason: input.reason,
        actor: input.actor ?? 'system',
      },
    }),
    prisma.contact.update({
      where: { id: contact.id },
      data: {
        commercialStage: input.toStage,
        // Conversão automática Lead → Cliente: etapa CLIENTE = já comprou/
        // agendou de verdade (regra/pagamento/agendamento) — nunca manual.
        ...(input.toStage === 'CLIENT' && contact.type === 'LEAD' ? { type: 'CLIENT' } : {}),
      },
    }),
  ]);
  return { changed: true };
}
