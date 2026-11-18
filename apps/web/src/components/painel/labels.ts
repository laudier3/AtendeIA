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
  HUMAN_ACTIVE: 'Atendimento humano',
} as const;

export type ConversationStatusKey = keyof typeof CONVERSATION_STATUS_LABELS;

export const CONTACT_TYPE_LABELS = {
  LEAD: 'Lead',
  CLIENT: 'Cliente',
} as const;

export type ContactTypeKey = keyof typeof CONTACT_TYPE_LABELS;

/** Temperatura comercial do contato (Inteligência Comercial, nov/2026). */
export const COMMERCIAL_TEMPERATURE_LABELS = {
  HOT: 'Quente',
  WARM: 'Morno',
  COLD: 'Frio',
} as const;

export type CommercialTemperatureKey = keyof typeof COMMERCIAL_TEMPERATURE_LABELS;

/** Etapa do funil comercial (Inteligência Comercial, nov/2026). */
export const CONTACT_STAGE_LABELS = {
  NEW: 'Novo',
  QUALIFYING: 'Em qualificação',
  INTERESTED: 'Interessado',
  NEGOTIATING: 'Em negociação',
  CLIENT: 'Cliente',
  INACTIVE: 'Inativo',
  RECOVERABLE: 'Recuperável',
  LOST: 'Perdido',
} as const;

export type ContactStageKey = keyof typeof CONTACT_STAGE_LABELS;

/** Status do acompanhamento comercial (follow-up). */
export const FOLLOWUP_STATUS_LABELS = {
  DRAFT: 'Aguardando aprovação',
  APPROVED: 'Aprovado',
  SENDING: 'Enviando',
  SENT: 'Enviado',
  REPLIED: 'Respondeu',
  CLOSED: 'Concluído',
  CANCELLED: 'Cancelado',
  FAILED: 'Falhou',
} as const;

export type FollowUpStatusKey = keyof typeof FOLLOWUP_STATUS_LABELS;

/** Tipo de acompanhamento comercial. */
export const FOLLOWUP_KIND_LABELS = {
  REENGAGEMENT: 'Reengajamento',
  RECOVERY: 'Recuperação',
  POST_SALE: 'Pós-venda',
} as const;

export type FollowUpKindKey = keyof typeof FOLLOWUP_KIND_LABELS;

/** Motivos honestos de um follow-up parado/falho. */
export const FOLLOWUP_ERROR_LABELS: Record<string, string> = {
  FORA_DA_JANELA_24H: 'Fora da janela de 24h — envia quando o contato interagir de novo',
  SEM_CONEXAO_ATIVA: 'Nenhuma conexão de WhatsApp ativa',
  SEM_CONEXAO_DISPONIVEL: 'Nenhuma conexão conseguiu entregar',
  ASSINATURA_INATIVA: 'Assinatura inativa',
  TEMPLATE_INVALIDO: 'Template inválido ou não aprovado na Meta',
  WABA_INVALIDO: 'Conta WhatsApp Business inválida — reconecte o número',
  TELEFONE_INVALIDO: 'Telefone inválido',
  OPTED_OUT: 'Contato pediu para não receber mensagens',
  FALHA_INTERNA: 'Falha interna — tente novamente',
};

/** Status do plano de campanhas proposto pela IA (Marketing Autônomo). */
export const CAMPAIGN_PLAN_STATUS_LABELS = {
  PROPOSED: 'Aguardando aprovação',
  APPROVED: 'Aprovado',
  REJECTED: 'Rejeitado',
  ARCHIVED: 'Arquivado',
} as const;

export type CampaignPlanStatusKey = keyof typeof CAMPAIGN_PLAN_STATUS_LABELS;

/** Status de uma campanha planejada (dentro de um plano). */
export const PLANNED_CAMPAIGN_STATUS_LABELS = {
  DRAFT: 'Aguardando aprovação',
  SCHEDULED: 'Agendada',
  CANCELLED: 'Cancelada',
} as const;

export type PlannedCampaignStatusKey = keyof typeof PLANNED_CAMPAIGN_STATUS_LABELS;

/** Motivos honestos de uma campanha planejada que não pôde ser aprovada. */
export const PLANNED_CAMPAIGN_ERROR_LABELS: Record<string, string> = {
  SEGMENTO_VAZIO: 'O segmento está vazio — ninguém atende aos critérios agora',
  SEM_DESTINATARIOS_VALIDOS: 'Nenhum destinatário válido (telefone sem DDI ou opt-out)',
};

/** Origem do contato no CRM (Fase 9). */
export const CONTACT_SOURCE_LABELS = {
  WHATSAPP: 'WhatsApp',
  MANUAL: 'Manual',
  IMPORT: 'Importado',
} as const;

export type ContactSourceKey = keyof typeof CONTACT_SOURCE_LABELS;

/** Telefone do banco (só dígitos) → exibição "+55 (11) 99999-8888". */
export function formatContactPhone(phone: string | null | undefined): string {
  const digits = phone ?? '';
  if (digits.length === 12 && digits.startsWith('55')) {
    return `+${digits.slice(0, 2)} (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`;
  }
  if (digits.length === 13 && digits.startsWith('55')) {
    return `+${digits.slice(0, 2)} (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  return digits;
}

/** Limites conhecidos dos planos (usado na seção de planos e configurações). */
export const LIMIT_LABELS: Record<string, string> = {
  users: 'Usuários',
  whatsappNumbers: 'Números de WhatsApp',
  professionals: 'Profissionais',
  messagesPerMonth: 'Mensagens por mês',
  campaignsPerMonth: 'Campanhas por mês',
};

/** Tipo de site da biblioteca (Fase 9). */
export const SITE_KIND_LABELS = {
  ECOMMERCE: 'Ecommerce',
  COMPANY: 'Empresa',
} as const;

export type SiteKindKey = keyof typeof SITE_KIND_LABELS;

/** Plataforma detectada (heuristicamente) — exibida como badge. */
export const SITE_PLATFORM_LABELS = {
  shopify: 'Shopify',
  nuvemshop: 'Nuvemshop',
  tray: 'Tray',
  vtex: 'VTEX',
  woocommerce: 'WooCommerce',
  'loja-integrada': 'Loja Integrada',
  wix: 'Wix',
} as const;

export type SitePlatformKey = keyof typeof SITE_PLATFORM_LABELS;

/** Tipo de oferta na campanha (produto × página de anúncio). */
export const SITE_OFFER_KIND_LABELS = {
  PRODUCT: 'Produto',
  PAGE: 'Página',
} as const;

/** Canal da campanha (unificada na lista — Fase 9). */
export const CAMPAIGN_CHANNEL_LABELS = {
  EMAIL: 'E-mail',
  WHATSAPP: 'WhatsApp',
} as const;

export type CampaignChannelKey = keyof typeof CAMPAIGN_CHANNEL_LABELS;

/** Status da campanha (unificado; WHATSAPP ganhou agendamento — Fase 9). */
export const CAMPAIGN_STATUS_LABELS = {
  DRAFT: 'Rascunho',
  SENT: 'Enviada',
  SCHEDULED: 'Agendada',
  SENDING: 'Enviando…',
  CANCELLED: 'Cancelada',
  FAILED: 'Falhou',
} as const;

export type CampaignStatusKey = keyof typeof CAMPAIGN_STATUS_LABELS;

/** Motivo de falha por destinatário (relatório da campanha — Fase 9). */
export const RECIPIENT_ERROR_LABELS = {
  FORA_DA_JANELA_24H: 'Fora da janela de 24h (sem template aprovado)',
  SEM_CONEXAO_DISPONIVEL: 'Nenhuma conexão ativa alcança este número',
  ASSINATURA_INATIVA: 'Assinatura inativa na hora do envio',
  FALHA_INTERNA: 'Falha interna no envio',
  TEMPLATE_INVALIDO: 'Template ausente, não aprovado ou incompatível na Meta',
  WABA_INVALIDO: 'ID da conta WhatsApp inválido na conexão — reconecte o número em Integrações',
  SEM_CONSENTIMENTO: 'Contato sem consentimento registrado (LGPD)',
  TELEFONE_INVALIDO: 'Telefone inválido para o WhatsApp (sem código do país?)',
  NAO_ENTREGAVEL: 'Número fora do WhatsApp ou impossível de entregar (Meta)',
  ENVIO_RETIDO: 'Meta reteve o envio — tente novamente em 24h',
  ENTREGA_FALHOU: 'Meta aceitou, mas a entrega falhou (webhook)',
} as const;

export type RecipientErrorKey = keyof typeof RECIPIENT_ERROR_LABELS;

/** Status por destinatário no relatório. */
export const RECIPIENT_STATUS_LABELS = {
  PENDING: 'Pendente',
  SENT: 'Enviada',
  FAILED: 'Falhou',
  OPTED_OUT: 'Opt-out',
} as const;

export type RecipientStatusKey = keyof typeof RECIPIENT_STATUS_LABELS;
