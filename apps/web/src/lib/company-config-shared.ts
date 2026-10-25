// ─── Tipos e rótulos da configuração obrigatória da empresa ─────────
// Módulo SEM importações (browser-safe E worker-safe): os client components
// do modal importam daqui — nunca do core, que puxa o Prisma para o bundle.
// O core re-exporta estes mesmos símbolos para quem já vive no servidor.

export type CompanyConfigStatusKey = 'NOT_CONFIGURED' | 'INCOMPLETE' | 'COMPLETE';

/** Campos de identidade da empresa (passo 1 do modal). */
export type CompanyIdentityInput = {
  segment: string | null;
  description: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
};

/** Extras de comportamento da IA (passo 2 do modal). */
export type CompanyAiExtrasInput = {
  aiGreeting: string | null;
  aiPresentation: string | null;
  humanTransferRules: string | null;
};

/** Títulos FIXOS dos itens INFO do formulário "Dados da empresa para a
 * IA". Desde a sincronização (out/2026) só 'Formas de pagamento' e
 * 'Contato' vivem como itens INFO: 'Sobre a empresa' e 'Endereço' têm o
 * CompanyConfig como fonte canônica (description/address) — os títulos
 * permanecem aqui para a tool excluir o legado e a migração desligá-lo. */
export const COMPANY_INFO_TITLES = {
  about: 'Sobre a empresa',
  address: 'Endereço',
  paymentMethods: 'Formas de pagamento',
  contact: 'Contato',
} as const;

/** Requisitos para o status COMPLETE — validados SÓ no backend. */
export type CompanyConfigRequirements = {
  segment: boolean;
  services: boolean;
  agenda: boolean;
  faq: boolean;
};

/** Rótulos humanos dos requisitos (listas de pendências do modal). */
export const COMPANY_CONFIG_REQUIREMENT_LABELS: Record<keyof CompanyConfigRequirements, string> = {
  segment: 'Segmento da empresa (passo 1)',
  services: 'Pelo menos 1 serviço ativo no catálogo (passo 3)',
  agenda: 'Pelo menos 1 horário de atendimento na agenda (passo 4)',
  faq: 'Pelo menos 1 pergunta frequente (passo 5)',
};

/** Dados serializáveis que o modal recebe do servidor (nunca do browser). */
export type CompanyConfigOverview = {
  status: CompanyConfigStatusKey;
  persistedStatus: CompanyConfigStatusKey | null;
  identity: CompanyIdentityInput;
  ai: CompanyAiExtrasInput;
  requirements: CompanyConfigRequirements;
  counts: {
    services: number;
    products: number;
    agendaWindows: number;
    professionals: number;
    faqItems: number;
  };
  faq: Array<{ id: string; question: string }>;
};
