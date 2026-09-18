/**
 * Rótulos pt-BR dos status/tipos do painel (Fase 4) — fonte única para
 * badges, listas e filtros. Módulo PURO (sem 'use client'): pode ser
 * importado tanto por componentes server quanto client.
 */

/** Iniciais do usuário para o avatar (máx. 2 letras). */
export function initialsOf(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((part) => part.charAt(0))
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

export const CONVERSATION_STATUS_LABELS = {
  OPEN: 'Em andamento',
  UNREAD: 'Não lido',
  RESOLVED: 'Resolvido',
  AWAITING_HUMAN: 'Aguardando humano',
} as const;

export type ConversationStatusKey = keyof typeof CONVERSATION_STATUS_LABELS;

export const CONTACT_TYPE_LABELS = {
  LEAD: 'Lead',
  CLIENT: 'Cliente',
} as const;

export type ContactTypeKey = keyof typeof CONTACT_TYPE_LABELS;

/** Limites conhecidos dos planos (usado na seção de planos e configurações). */
export const LIMIT_LABELS: Record<string, string> = {
  users: 'Usuários',
  whatsappNumbers: 'Números de WhatsApp',
  professionals: 'Profissionais',
  messagesPerMonth: 'Mensagens por mês',
  campaignsPerMonth: 'Campanhas por mês',
};
