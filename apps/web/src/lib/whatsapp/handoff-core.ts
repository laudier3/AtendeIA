// ─── Handoff para humano (Fase 6) ────────────────────────────────
// Detecção determinística do pedido explícito de atendente ANTES da IA
// (keywords pt-BR, mesmo padrão do projeto de referência) + transição
// AWAITING_HUMAN com auditoria. O marcador [HANDOFF] do LLM é tratado
// no agent-core; aqui fica a transição de estado. Worker-safe.

import { prisma } from '@smartatende/database';

/** Mensagem de confirmação enviada quando o handoff é detectado (e quando
 * o LLM emite [HANDOFF] sem texto próprio). */
export const DEFAULT_HANDOFF_MESSAGE =
  'Claro! Vou chamar um atendente humano. Um momento, por favor.';

/** Normaliza para detecção: trim, lowercase, sem acentos (NFD). */
export function normalizeForDetection(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Padrões de pedido EXPLÍCITO de humano. Palavras soltas arriscadas
 * ("pessoa" sozinha casa "duas pessoas" em agendamento) só valem em
 * frases de pedido de transferência.
 */
const HANDOFF_PATTERNS: readonly RegExp[] = [
  /atendente/,
  /humano/,
  /falar com (uma |um |a )?(pessoa|humano|atendente|alguem)/,
  /quero falar/,
  /gerente|supervisor|consultor/,
  /me transfere|transfer(e|ir)/,
  /passa pra/,
  /nao resolveu|nao ajudou|nao sabe|inutil/,
];

/** A mensagem pede explicitamente um atendente humano? */
export function detectHandoffRequest(text: string): boolean {
  const normalized = normalizeForDetection(text);
  return HANDOFF_PATTERNS.some((pattern) => pattern.test(normalized));
}

export type HandoffSource = 'keyword' | 'llm';

/**
 * Transição idempotente OPEN/UNREAD → AWAITING_HUMAN com auditoria.
 * Conversas RESOLVED não são reabertas. Retorna true quando a transição
 * aconteceu (fonte da verdade para auditar sem duplicar).
 */
export async function markConversationAwaitingHuman(
  tenantId: string,
  conversationId: string,
  source: HandoffSource,
): Promise<boolean> {
  const updated = await prisma.conversation.updateMany({
    where: { id: conversationId, tenantId, deletedAt: null, status: { in: ['OPEN', 'UNREAD'] } },
    data: { status: 'AWAITING_HUMAN' },
  });
  if (updated.count === 0) return false;

  // Auditoria em try/catch próprio — falha de audit nunca derruba o fluxo.
  try {
    await prisma.auditLog.create({
      data: {
        action: 'conversation.handoff',
        tenantId,
        metadata: { source, conversationId },
      },
    });
  } catch (error) {
    console.warn('[whatsapp] falha ao auditar handoff:', error);
  }
  return true;
}
