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

/**
 * Janela da regra dos 60 minutos (spec §16): depois de uma mensagem do
 * HUMANO, a IA fica silenciosa e só reassume quando
 * now - lastHumanMessageAt >= este valor (ou o cliente pede
 * explicitamente para voltar para a IA). Controle 100% backend — o
 * check acontece no worker ao processar cada inbound, sem timer de
 * navegador.
 */
export const HUMAN_ACTIVE_WINDOW_MS = 60 * 60 * 1000;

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
  // Pedido de IA vence pedido de humano: "quero falar com a ia" casa o
  // /quero falar/ genérico, mas não é handoff (nem em OPEN — era um falso
  // handoff pré-existente).
  if (detectResumeAiRequest(text)) return false;
  return HANDOFF_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Padrões de pedido EXPLÍCITO de retorno à IA enquanto a conversa espera
 * humano. Frases curtas e inequívocas — "oi"/"olá" sozinhos NÃO reativam
 * (mensagens simples continuam esperando o humano; o sino mostra a
 * conversa como não lida). Sem sobreposição com HANDOFF_PATTERNS além do
 * /quero falar/ genérico — o guard em detectHandoffRequest resolve.
 */
const RESUME_AI_PATTERNS: readonly RegExp[] = [
  /continuar com (a |o )?(ia|bot|robo|assistente)/,
  /continuar .* com voce/,
  /voltar? (para|com) (a |o )?(ia|bot|robo|assistente)/,
  /falar com (a |o )?(ia|bot|robo|assistente)/,
  /(quero|chama|pode) (a |o )?(ia|bot|robo|assistente)/,
  /(ia|bot|robo|assistente)( de novo| novamente| outra vez| responde| pode responder)/,
  /esquec(e|a|er) (o |a |de |do )?(humano|atendente)/,
  /dispens(a|ar|e) (o |a )?(humano|atendente)/,
  /cancelar (o )?atendente/,
  /desist(i|ir|o) (do|de) (humano|atendente)/,
  /sem (o |a )?(humano|atendente)/,
  /quero (a |o )?(ia|bot|robo) responder/,
  /(a |o )?(ia|bot|robo|assistente) pode responder/,
  /(responder|responde)[,.]? (a |o )?(ia|bot|robo|assistente)/,
];

/** O cliente pede para VOLTAR para a IA (conversa aguardando humano)? */
export function detectResumeAiRequest(text: string): boolean {
  const normalized = normalizeForDetection(text);
  return RESUME_AI_PATTERNS.some((pattern) => pattern.test(normalized));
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

/**
 * Transição AWAITING_HUMAN → OPEN quando o CLIENTE pede para voltar para
 * a IA (detectResumeAiRequest). Idempotente: se o humano respondeu no
 * meio (status já OPEN), o updateMany casa 0 linhas e não mexe em nada.
 * Retorna true quando a transição aconteceu.
 */
export async function resumeConversationFromAwaitingHuman(
  tenantId: string,
  conversationId: string,
): Promise<boolean> {
  const updated = await prisma.conversation.updateMany({
    where: { id: conversationId, tenantId, deletedAt: null, status: 'AWAITING_HUMAN' },
    data: { status: 'OPEN' },
  });
  if (updated.count === 0) return false;

  // Auditoria em try/catch próprio — falha de audit nunca derruba o fluxo.
  try {
    await prisma.auditLog.create({
      data: {
        action: 'conversation.resume_ai',
        tenantId,
        metadata: { conversationId },
      },
    });
  } catch (error) {
    console.warn('[whatsapp] falha ao auditar retorno à IA:', error);
  }
  return true;
}

export type HumanActiveResumeReason = 'keyword' | 'panel' | 'window';

/** Audita `conversation.resume_ai` — falha de audit nunca derruba o fluxo. */
async function auditResumeFromHumanActive(
  tenantId: string,
  conversationId: string,
  reason: HumanActiveResumeReason,
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        action: 'conversation.resume_ai',
        tenantId,
        metadata: { conversationId, reason },
      },
    });
  } catch (error) {
    console.warn('[whatsapp] falha ao auditar retorno à IA:', error);
  }
}

/**
 * Transição HUMAN_ACTIVE → OPEN: keyword do cliente, botão do painel ou
 * janela dos 60 minutos expirada. Idempotente — se o status já não é
 * HUMAN_ACTIVE (ex.: outra resposta humana recém-escrita), o updateMany
 * casa 0 linhas e não mexe em nada. Retorna true quando a transição
 * aconteceu.
 */
export async function resumeConversationFromHumanActive(
  tenantId: string,
  conversationId: string,
  reason: HumanActiveResumeReason,
): Promise<boolean> {
  const updated = await prisma.conversation.updateMany({
    where: { id: conversationId, tenantId, deletedAt: null, status: 'HUMAN_ACTIVE' },
    data: { status: 'OPEN' },
  });
  if (updated.count === 0) return false;

  await auditResumeFromHumanActive(tenantId, conversationId, reason);
  return true;
}

/**
 * Variante da regra dos 60 minutos: só transiciona HUMAN_ACTIVE → OPEN
 * quando a última mensagem humana tem >= 60 minutos. A condição de tempo
 * vive no `where` do updateMany — à prova de corrida: se o humano
 * responder de novo ENTRE a leitura do caller e este write, o timestamp
 * muda, 0 linhas casam e a IA permanece bloqueada (o contador reiniciou).
 * Timestamp null (linhas antigas/migradas) é tratado como NUNCA expirado
 * — o botão do painel continua disponível para liberar.
 */
export async function resumeConversationFromHumanActiveIfExpired(
  tenantId: string,
  conversationId: string,
  lastHumanMessageAt: Date | null,
): Promise<boolean> {
  if (lastHumanMessageAt === null) return false;
  const cutoff = new Date(Date.now() - HUMAN_ACTIVE_WINDOW_MS);
  if (lastHumanMessageAt.getTime() > cutoff.getTime()) return false;

  const updated = await prisma.conversation.updateMany({
    where: {
      id: conversationId,
      tenantId,
      deletedAt: null,
      status: 'HUMAN_ACTIVE',
      lastHumanMessageAt: { lte: cutoff },
    },
    data: { status: 'OPEN' },
  });
  if (updated.count === 0) return false;

  await auditResumeFromHumanActive(tenantId, conversationId, 'window');
  return true;
}
