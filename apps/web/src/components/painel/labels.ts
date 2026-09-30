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
