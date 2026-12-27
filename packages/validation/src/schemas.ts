import { z } from 'zod';

import { isValidCnpj, isValidCpf } from './brazil';

/**
 * Schemas de validação reutilizáveis para as bordas do sistema
 * (route handlers, server actions, webhooks).
 */

/** Identificador UUID (v4) — usado por ids de todas as entidades. */
export const uuidSchema = z.string().uuid('Identificador inválido');

/** Email normalizado: trim + lowercase, formato válido, até 254 chars. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.string().email('Email inválido'));

/** Telefone em formato internacional (E.164), dígitos apenas. */
export const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+\d{10,15}$/, 'Telefone deve estar no formato internacional: +55DDNNNNNNNNN');

/** Parâmetros de paginação baseados em página (com limites). */
export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type Pagination = z.infer<typeof paginationSchema>;

/** Parâmetros de busca por texto (trim + tamanho máximo). */
export const searchQuerySchema = z.string().trim().max(200).optional().default('');

/** Política de senha: mín. 8 chars, com maiúscula, minúscula e número. */
export const passwordRule = z
  .string()
  .min(8, 'A senha deve ter pelo menos 8 caracteres')
  .max(128, 'A senha deve ter no máximo 128 caracteres')
  .regex(/[a-z]/, 'A senha deve conter pelo menos uma letra minúscula')
  .regex(/[A-Z]/, 'A senha deve conter pelo menos uma letra maiúscula')
  .regex(/[0-9]/, 'A senha deve conter pelo menos um número');

/** Cadastro: usuário + empresa + plano opcional (código validado no banco). */
export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Informe seu nome').max(120, 'Nome muito longo'),
  email: emailSchema,
  password: passwordRule,
  companyName: z
    .string()
    .trim()
    .min(2, 'Informe o nome da empresa')
    .max(120, 'Nome da empresa muito longo'),
  planCode: z.string().trim().max(40).optional(),
});

export type RegisterInput = z.infer<typeof registerSchema>;

/** Login: email + senha. */
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Informe a senha').max(128, 'Senha inválida'),
});

export type LoginInput = z.infer<typeof loginSchema>;

/** Atualização do nome da empresa no painel (Fase 4). */
export const updateTenantNameSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'O nome precisa de pelo menos 2 caracteres')
    .max(120, 'O nome pode ter no máximo 120 caracteres'),
});

export type UpdateTenantNameInput = z.infer<typeof updateTenantNameSchema>;

/** Tema de interface do usuário (toggle claro/escuro). */
export const updateThemeSchema = z.object({
  theme: z.enum(['light', 'dark'], { message: 'Tema inválido' }),
});

export type UpdateThemeInput = z.infer<typeof updateThemeSchema>;

/**
 * Número do WhatsApp da empresa: E.164 (+55DDNNNNNNNNN) OU vazio — vazio
 * limpa o campo. Regex único garante uma única mensagem de erro
 * determinística no flatten().fieldErrors.
 */
export const optionalPhoneSchema = z
  .string()
  .trim()
  .regex(/^\+\d{10,15}$|^$/, 'Telefone deve estar no formato internacional: +55DDNNNNNNNNN');

export const updateTenantWhatsAppNumberSchema = z.object({
  whatsappNumber: optionalPhoneSchema,
});

export type UpdateTenantWhatsAppNumberInput = z.infer<typeof updateTenantWhatsAppNumberSchema>;

/** Assinatura de plano: apenas o código — o preço NUNCA vem do client. */
export const subscribePlanSchema = z.object({
  planCode: z.string().trim().min(1, 'Informe o plano').max(40, 'Plano inválido'),
});

export type SubscribePlanInput = z.infer<typeof subscribePlanSchema>;

// ─── Cartões e pagamento (Fase 11) ─────────────────────────────
// IDs da Stripe chegam do client só como referência (nunca como fonte de
// preço/customer — o customer sempre vem do banco no servidor).

/** ID de objeto da Stripe com prefixo fixo (pm_, seti_, cs_…). */
function stripeIdSchema(prefix: string) {
  return z
    .string()
    .trim()
    .regex(new RegExp(`^${prefix}_[A-Za-z0-9]+$`), 'Identificador inválido')
    .max(200);
}

/** PaymentMethod de cartão salvo (pm_…). */
export const stripePaymentMethodIdSchema = stripeIdSchema('pm');

/** SetupIntent do cadastro de cartão (seti_…). */
export const stripeSetupIntentIdSchema = stripeIdSchema('seti');

/** Checkout Session (cs_…) — prova do pagamento na tela de sucesso. */
export const stripeSessionIdSchema = stripeIdSchema('cs');

/** Confirmação do cadastro de cartão após o confirmSetup no client. */
export const completeCardSetupSchema = z.object({
  setupIntentId: stripeSetupIntentIdSchema,
});

export type CompleteCardSetupInput = z.infer<typeof completeCardSetupSchema>;

/** Pagamento imediato com cartão salvo (o valor vem do servidor). */
export const payNowSchema = z.object({
  paymentMethodId: stripePaymentMethodIdSchema,
});

export type PayNowInput = z.infer<typeof payNowSchema>;

/** Conexão com a WhatsApp Cloud API: ids numéricos da Meta + access token.
 * O token de verificação é GERADO no servidor (Fase 7) — não há mais campo. */
export const whatsAppConnectionSchema = z.object({
  phoneNumberId: z
    .string()
    .trim()
    .regex(/^\d{8,64}$/, 'ID do número inválido — use apenas dígitos'),
  businessAccountId: z
    .string()
    .trim()
    .regex(/^\d{8,64}$/, 'ID da conta comercial inválido — use apenas dígitos'),
  accessToken: z
    .string()
    .trim()
    .min(20, 'Token de acesso muito curto')
    .max(1024, 'Token de acesso muito longo'),
  /** Checkbox "Configurar webhook automaticamente" (presente = 'on'). */
  autoSubscribe: z.literal('on').optional(),
  /** Nome/telefone amigáveis descobertos no Graph (modo automático). */
  displayName: z.string().trim().min(1).max(120).optional(),
  displayPhone: z
    .string()
    .trim()
    .regex(/^\d{8,20}$/, 'Telefone do número inválido')
    .optional(),
});

export type WhatsAppConnectionInput = z.infer<typeof whatsAppConnectionSchema>;

/** Mensagens do chat de IA do painel (limites na borda — spec §33). */
export const chatRequestSchema = z
  .object({
    messages: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          content: z
            .string()
            .trim()
            .min(1, 'Mensagem vazia')
            .max(4000, 'Mensagem muito longa (máx. 4000 caracteres)'),
        }),
      )
      .min(1, 'Informe ao menos uma mensagem')
      .max(40, 'Histórico muito longo (máx. 40 mensagens)'),
    conversationId: uuidSchema.optional(),
  })
  .refine((data) => data.messages[data.messages.length - 1]?.role === 'user', {
    message: 'A última mensagem deve ser do usuário',
    path: ['messages'],
  });

export type ChatRequestInput = z.infer<typeof chatRequestSchema>;

/**
 * Mensagens do chat de SUPORTE do SaaS (tira-dúvidas dos clientes da
 * smartatende). Conversa efêmera: sem conversationId e com histórico menor
 * que o chat de IA do painel — nada de suporte é persistido no servidor.
 */
export const supportChatRequestSchema = z
  .object({
    messages: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          content: z
            .string()
            .trim()
            .min(1, 'Mensagem vazia')
            .max(2000, 'Mensagem muito longa (máx. 2000 caracteres)'),
        }),
      )
      .min(1, 'Informe ao menos uma mensagem')
      .max(20, 'Histórico muito longo (máx. 20 mensagens)'),
  })
  .refine((data) => data.messages[data.messages.length - 1]?.role === 'user', {
    message: 'A última mensagem deve ser do usuário',
    path: ['messages'],
  });

export type SupportChatRequestInput = z.infer<typeof supportChatRequestSchema>;

/** Pergunta/resposta da FAQ de suporte do SaaS (editor /admin/faq). */
export const supportFaqItemSchema = z.object({
  question: z
    .string()
    .trim()
    .min(3, 'Pergunta muito curta (mín. 3 caracteres)')
    .max(300, 'Pergunta muito longa (máx. 300 caracteres)'),
  answer: z
    .string()
    .trim()
    .min(3, 'Resposta muito curta (mín. 3 caracteres)')
    .max(2000, 'Resposta muito longa (máx. 2000 caracteres)'),
});

export type SupportFaqItemInput = z.infer<typeof supportFaqItemSchema>;

/** Criação de item da FAQ de suporte pelo admin. */
export const supportFaqCreateSchema = supportFaqItemSchema;
export type SupportFaqCreateInput = z.infer<typeof supportFaqCreateSchema>;

/** Edição de item da FAQ de suporte pelo admin. */
export const supportFaqUpdateSchema = supportFaqItemSchema.extend({
  id: uuidSchema,
});
export type SupportFaqUpdateInput = z.infer<typeof supportFaqUpdateSchema>;

// ─── Feedback (envio pelo usuário do painel + triagem do admin) ──────────

/** Remove caracteres de controle (mantém \n e \t) — anti-injeção de lixo
 * invisível nos textos livres; o XSS é coberto pela renderização (React). */
function sanitizeFeedbackText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

export const feedbackCategorySchema = z.enum(['SUGGESTION', 'BUG', 'COMPLAINT', 'PRAISE'], {
  message: 'Categoria inválida',
});
export const feedbackPrioritySchema = z.enum(['LOW', 'MEDIUM', 'HIGH'], {
  message: 'Prioridade inválida',
});
export const feedbackStatusSchema = z.enum(['RECEIVED', 'IN_ANALYSIS', 'COMPLETED', 'REJECTED'], {
  message: 'Status inválido',
});

/** Envio de feedback pelo usuário autenticado do painel (POST /api/feedback).
 * sourcePage é declarado pelo client (pathname atual) e validado: o servidor
 * NUNCA confia cegamente no valor recebido. */
export const feedbackCreateSchema = z.object({
  category: feedbackCategorySchema,
  title: z
    .string()
    .transform(sanitizeFeedbackText)
    .pipe(z.string().min(5, 'Título muito curto (mín. 5 caracteres)'))
    .pipe(z.string().max(120, 'Título muito longo (máx. 120 caracteres)')),
  description: z
    .string()
    .transform(sanitizeFeedbackText)
    .pipe(z.string().min(10, 'Descrição muito curta (mín. 10 caracteres)'))
    .pipe(z.string().max(5000, 'Descrição muito longa (máx. 5000 caracteres)')),
  priority: feedbackPrioritySchema.optional(),
  /** Nota de satisfação opcional (1–5) — clique de novo remove. */
  satisfaction: z.number().int().min(1, 'Nota entre 1 e 5').max(5, 'Nota entre 1 e 5').optional(),
  sourcePage: z
    .string()
    .trim()
    .max(200, 'Origem inválida')
    .refine((value) => value === '' || value.startsWith('/'), 'Origem inválida')
    .optional(),
});

export type FeedbackCreateInput = z.infer<typeof feedbackCreateSchema>;

/** Triagem administrativa (server action do detalhe em /admin/feedback). */
export const feedbackAdminUpdateSchema = z
  .object({
    id: uuidSchema,
    status: feedbackStatusSchema.optional(),
    priority: feedbackPrioritySchema.optional(),
  })
  .refine((data) => data.status !== undefined || data.priority !== undefined, {
    message: 'Nada para atualizar',
  });

export type FeedbackAdminUpdateInput = z.infer<typeof feedbackAdminUpdateSchema>;

/** Modal de avaliação do painel (out/2026): aparece 1x/dia e some de vez
 * quando o usuário avalia. `submit` exige nota 1–5; o comentário é
 * opcional e passa pela MESMA sanitização dos textos de feedback. */
export const ratingPromptSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('dismiss') }),
  z.object({
    action: z.literal('submit'),
    rating: z.number().int().min(1, 'Nota entre 1 e 5').max(5, 'Nota entre 1 e 5'),
    comment: z
      .string()
      .transform(sanitizeFeedbackText)
      .pipe(z.string().max(2000, 'Comentário muito longo (máx. 2000 caracteres)'))
      .optional(),
  }),
]);

export type RatingPromptInput = z.infer<typeof ratingPromptSchema>;

/** Pedido de recuperação de senha: só o e-mail (anti-enumeração na ação). */
export const requestPasswordResetSchema = z.object({
  email: emailSchema,
});

export type RequestPasswordResetInput = z.infer<typeof requestPasswordResetSchema>;

/** Redefinição de senha: token do link + nova senha confirmada. */
export const resetPasswordSchema = z
  .object({
    token: z.string().trim().min(20, 'Link inválido').max(256, 'Link inválido'),
    password: passwordRule,
    confirmPassword: z.string().min(1, 'Confirme a nova senha'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'As senhas não conferem',
    path: ['confirmPassword'],
  });

export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

/** Reenvio do e-mail de confirmação (mesma política anti-enumeração). */
export const resendVerificationSchema = z.object({
  email: emailSchema,
});

export type ResendVerificationInput = z.infer<typeof resendVerificationSchema>;

/**
 * Campanha de marketing (Fase 8): conteúdo + destinatários digitados +
 * consentimento explícito por destinatário (LGPD §12). O parse dos
 * destinatários (split por linha/vírgula, limite de 500) fica na action
 * para devolver erro de campo preciso.
 */
export const campaignSchema = z.object({
  subject: z
    .string()
    .trim()
    .min(2, 'Informe o assunto da campanha')
    .max(150, 'Assunto muito longo (máx. 150 caracteres)'),
  content: z
    .string()
    .trim()
    .min(1, 'Escreva o conteúdo da campanha')
    .max(5000, 'Conteúdo muito longo (máx. 5000 caracteres)'),
  recipients: z
    .string()
    .min(1, 'Informe ao menos um destinatário')
    .max(50000, 'Lista de destinatários muito longa'),
  consent: z.literal('on', {
    message: 'Confirme que você tem consentimento dos destinatários (LGPD)',
  }),
  /** Link da biblioteca de sites (opcional) — SiteOffer do tenant,
   * revalidado no servidor; vazio = campanha sem link. */
  offerId: uuidSchema.optional().or(z.literal('')),
});

export type CampaignInput = z.infer<typeof campaignSchema>;

/**
 * Perfil do usuário (painel → Meu perfil). Telefone/CEP/documento SEMPRE
 * dígitos (a máscara é responsabilidade do client); UF maiúscula com 2
 * letras. O par tipo+número do documento é consistente E o número passa
 * na validação matemática (CPF/CNPJ reais — nunca só contagem).
 */
export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(2, 'Informe seu nome').max(120, 'Nome muito longo'),
    phone: z
      .string()
      .trim()
      .regex(/^\d{10,11}$|^$/, 'Telefone inválido — informe DDD + número'),
    documentType: z.enum(['CPF', 'CNPJ']).or(z.literal('')),
    document: z
      .string()
      .trim()
      .regex(/^\d{11}$|^\d{14}$|^$/, 'Documento inválido — informe apenas números'),
    zipCode: z
      .string()
      .trim()
      .regex(/^\d{8}$|^$/, 'CEP inválido — 8 dígitos'),
    address: z.string().trim().max(120, 'Endereço muito longo'),
    addressNumber: z.string().trim().max(20, 'Número muito longo'),
    complement: z.string().trim().max(120, 'Complemento muito longo'),
    neighborhood: z.string().trim().max(120, 'Bairro muito longo'),
    city: z.string().trim().max(120, 'Cidade muito longa'),
    state: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$|^$/, 'UF inválida — use 2 letras'),
    country: z.string().trim().max(60, 'País muito longo'),
  })
  .refine((data) => (data.documentType === '' ? data.document === '' : data.document !== ''), {
    message: 'Informe o documento e o tipo (CPF ou CNPJ) juntos',
    path: ['document'],
  })
  .refine(
    (data) => {
      if (data.document === '' || data.documentType === '') return true;
      return data.documentType === 'CPF' ? isValidCpf(data.document) : isValidCnpj(data.document);
    },
    { message: 'Documento inválido — verifique os dígitos', path: ['document'] },
  );

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

/**
 * Corpo de mensagem editado pelo painel. O limite acompanha o do texto
 * do WhatsApp Cloud API (4096 chars) — editar não pode inchar a linha.
 */
export const editMessageBodySchema = z
  .string()
  .trim()
  .min(1, 'Informe o texto da mensagem')
  .max(4096, 'Mensagem muito longa — limite de 4096 caracteres');

/**
 * Chave PIX do afiliado: tipo conhecido + valor no limite do PSP. A
 * validação matemática (CPF/CNPJ) fica no lib de afiliados — aqui só a
 * borda (tipo e tamanho). O cliente nunca manda máscara/estado.
 */
export const pixKeySchema = z.object({
  type: z.enum(['CPF', 'CNPJ', 'EMAIL', 'PHONE', 'RANDOM'], {
    message: 'Tipo de chave PIX inválido',
  }),
  value: z.string().trim().min(1, 'Informe a chave PIX').max(140, 'Chave PIX muito longa'),
});

export type PixKeyInput = z.infer<typeof pixKeySchema>;

/** Listagens do painel do afiliado: paginação + filtro de status opcional. */
export const affiliateListQuerySchema = paginationSchema.extend({
  status: z.string().trim().max(20).optional(),
});

export type AffiliateListQuery = z.infer<typeof affiliateListQuerySchema>;

/**
 * Configurações do programa de afiliados editadas pelo admin. Dinheiro em
 * CENTAVOS (inteiro — nunca float, spec §26) e janela em dias inteiros.
 */
export const adminAffiliateSettingsSchema = z.object({
  programEnabled: z.preprocess(
    (value) => (value === 'on' ? true : value === undefined ? false : value),
    z.boolean(),
  ),
  commissionAmountCents: z.coerce
    .number()
    .int('Comissão deve ser em centavos inteiros')
    .min(100, 'Comissão mínima: R$ 1,00')
    .max(10000000, 'Comissão muito alta'),
  attributionWindowDays: z.coerce
    .number()
    .int('Janela de atribuição deve ser em dias inteiros')
    .min(1, 'Janela mínima: 1 dia')
    .max(365, 'Janela máxima: 365 dias'),
  minimumPayoutCents: z.coerce
    .number()
    .int('Saque mínimo deve ser em centavos inteiros')
    .min(100, 'Saque mínimo: R$ 1,00')
    .max(10000000, 'Saque mínimo muito alto'),
  eligiblePlanCodes: z
    .string()
    .transform((value) =>
      value
        .split(',')
        .map((item) => item.trim().toUpperCase())
        .filter(Boolean),
    )
    .pipe(z.array(z.string().min(1).max(40)).max(20)),
});

export type AdminAffiliateSettingsInput = z.infer<typeof adminAffiliateSettingsSchema>;

/** Registro do pagamento externo de um saque pelo admin (spec §28). */
export const adminPayoutProcessSchema = z.object({
  externalReference: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export type AdminPayoutProcessInput = z.infer<typeof adminPayoutProcessSchema>;

/** Edição administrativa de usuário: SOMENTE campos permitidos (spec §6). */
export const adminUserUpdateSchema = z
  .object({
    name: z.string().trim().min(2, 'Informe o nome').max(120, 'Nome muito longo').optional(),
    blocked: z.boolean().optional(),
  })
  .refine((data) => data.name !== undefined || data.blocked !== undefined, {
    message: 'Informe ao menos um campo para atualizar',
  });

export type AdminUserUpdateInput = z.infer<typeof adminUserUpdateSchema>;

/** Criação de afiliado pelo admin: apenas o userId (spec §31). */
export const adminAffiliateCreateSchema = z.object({
  userId: uuidSchema,
});

export type AdminAffiliateCreateInput = z.infer<typeof adminAffiliateCreateSchema>;

/** Ativação/desativação de afiliado pelo admin. */
export const adminAffiliateStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'DISABLED'], { message: 'Status inválido' }),
});

export type AdminAffiliateStatusInput = z.infer<typeof adminAffiliateStatusSchema>;

/** Transição administrativa de comissão (spec §27): aprovar/cancelar/reverter. */
export const adminCommissionTransitionSchema = z.object({
  transition: z.enum(['approved', 'canceled', 'reversed'], {
    message: 'Transição inválida',
  }),
});

export type AdminCommissionTransitionInput = z.infer<typeof adminCommissionTransitionSchema>;

/**
 * Preço opcional em centavos: inteiro 0–10M ou null ("sob consulta").
 * '' (input vazio) vira null — mesmo caminho do JSON do servicesJson,
 * então um único schema serve às duas bordas.
 */
const optionalCentsSchema = z.preprocess(
  (value) => (value === '' || value === null || value === undefined ? null : value),
  z
    .number()
    .int('Preço em centavos inteiros')
    .min(0, 'Preço não pode ser negativo')
    .max(10000000, 'Preço muito alto')
    .nullable(),
);

/** Duração opcional em minutos: inteiro 1–1440 ou null; '' vira null. */
const optionalDurationSchema = z.preprocess(
  (value) => (value === '' || value === null || value === undefined ? null : value),
  z
    .number()
    .int('Duração em minutos inteiros')
    .min(1, 'Duração mínima: 1 minuto')
    .max(1440, 'Duração muito longa')
    .nullable(),
);

/** Intervalo entre atendimentos (min) — ''/null/undefined → null. */
const optionalGapSchema = z.preprocess(
  (value) => (value === '' || value === null || value === undefined ? null : value),
  z
    .number()
    .int('Intervalo em minutos inteiros')
    .min(0, 'Intervalo não pode ser negativo')
    .max(1440, 'Intervalo muito longo')
    .nullable(),
);

/** Item do catálogo central de serviços (Fase 12 — /painel/agenda/servicos).
 * Nome obrigatório; resto flexível por segmento (preço/duração/intervalo
 * null = sob consulta / não informada; e-commerce não tem duração). */
export const serviceCatalogSchema = z.object({
  name: z.string().trim().min(2, 'Informe o nome do serviço').max(120, 'Nome muito longo'),
  description: z.string().trim().max(500, 'Descrição muito longa (máx. 500 caracteres)').optional(),
  category: z.string().trim().max(120, 'Categoria muito longa').optional(),
  segment: z.string().trim().max(120, 'Segmento muito longo').optional(),
  kind: z.enum(['SERVICE', 'PRODUCT', 'BOTH']).optional(),
  modality: z.enum(['IN_PERSON', 'ONLINE', 'HOME_VISIT', 'OTHER']).optional(),
  priceCents: optionalCentsSchema,
  durationMinutes: optionalDurationSchema,
  gapMinutes: optionalGapSchema,
  requirements: z
    .string()
    .trim()
    .max(500, 'Requisitos muito longos (máx. 500 caracteres)')
    .optional(),
  internalNotes: z
    .string()
    .trim()
    .max(500, 'Observações muito longas (máx. 500 caracteres)')
    .optional(),
  // ── E-commerce (dez/2026) — campos de produto.
  sku: z.string().trim().max(40, 'SKU muito longo (máx. 40 caracteres)').optional(),
  stockQuantity: z
    .union([
      z.coerce.number().int('Estoque inteiro').min(0, 'Estoque não pode ser negativo').max(1000000),
      z.literal(''),
    ])
    .transform((value) => (value === '' ? null : value))
    .optional(),
  promoPriceCents: optionalCentsSchema.optional(),
  imageUrl: z.string().trim().max(500, 'Link da foto muito longo').optional(),
  variations: z
    .array(
      z.object({
        name: z.string().trim().min(1, 'Informe o nome da variação').max(40),
        values: z
          .array(z.string().trim().min(1).max(60))
          .min(1, 'Informe ao menos um valor')
          .max(30, 'Muitos valores (máx. 30)'),
      }),
    )
    .max(3, 'No máximo 3 variações por produto')
    .optional(),
});

export type ServiceCatalogInput = z.infer<typeof serviceCatalogSchema>;

/**
 * Formulário "dados da empresa" da IA. Campos de texto SEM mínimo (vazio
 * limpa o campo — a action grava null). Serviços não entram mais aqui
 * (Fase 12: catálogo central em /painel/agenda/servicos).
 */
export const companyInfoSchema = z.object({
  about: z.string().trim().max(2000, 'Apresentação muito longa (máx. 2000 caracteres)'),
  address: z.string().trim().max(300, 'Endereço muito longo (máx. 300 caracteres)'),
  workingHours: z.string().trim().max(300, 'Horário muito longo (máx. 300 caracteres)'),
  paymentMethods: z
    .string()
    .trim()
    .max(500, 'Formas de pagamento muito longas (máx. 500 caracteres)'),
  contact: z.string().trim().max(300, 'Contato muito longo (máx. 300 caracteres)'),
});

export type CompanyInfoInput = z.infer<typeof companyInfoSchema>;

/**
 * Criação/edição de plano pelo admin. Limites espelham as chaves usadas no
 * seed (users, whatsappNumbers, professionals, messagesPerMonth,
 * campaignsPerMonth) — números inteiros; preço em CENTAVOS.
 */
export const adminPlanSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, 'Informe o código')
    .max(40)
    .regex(/^[A-Z0-9_-]+$/, 'Código: letras maiúsculas, números, - e _'),
  name: z.string().trim().min(2, 'Informe o nome').max(120, 'Nome muito longo'),
  priceCents: z.coerce
    .number()
    .int('Preço em centavos inteiros')
    .min(0, 'Preço não pode ser negativo')
    .max(10000000, 'Preço muito alto'),
  users: z.coerce.number().int().min(0).max(10000).optional(),
  whatsappNumbers: z.coerce.number().int().min(0).max(10000).optional(),
  professionals: z.coerce.number().int().min(0).max(100000).optional(),
  messagesPerMonth: z.coerce.number().int().min(0).max(10000000).optional(),
  campaignsPerMonth: z.coerce.number().int().min(0).max(100000).optional(),
  active: z.preprocess(
    (value) => (value === 'on' ? true : value === undefined ? undefined : value),
    z.boolean().optional(),
  ),
});

export type AdminPlanInput = z.infer<typeof adminPlanSchema>;

/** Limites numéricos do plano montados a partir do schema (só os presentes). */
export function planLimitsOf(input: {
  [K in keyof AdminPlanInput]?: AdminPlanInput[K] | undefined;
}): Record<string, number> {
  const limits: Record<string, number> = {};
  for (const key of [
    'users',
    'whatsappNumbers',
    'professionals',
    'messagesPerMonth',
    'campaignsPerMonth',
  ] as const) {
    if (input[key] !== undefined) limits[key] = input[key];
  }
  return limits;
}

/** Janela de disponibilidade da agenda (grade semanal): dia da semana
 * (0=domingo…6=sábado) + faixa em minutos, múltiplos de 30 (o tamanho do
 * slot) com início antes do fim. O client serializa a grade em
 * windowsJson — a action valida cada janela com este schema. */
export const availabilityWindowSchema = z
  .object({
    dayOfWeek: z.number().int('Dia da semana inválido').min(0).max(6),
    startMinutes: z
      .number()
      .int('Horário de início inválido')
      .min(0)
      .max(1410)
      .refine((value) => value % 30 === 0, 'Horário deve alinhar aos slots de 30 minutos'),
    endMinutes: z
      .number()
      .int('Horário de fim inválido')
      .min(30)
      .max(1440)
      .refine((value) => value % 30 === 0, 'Horário deve alinhar aos slots de 30 minutos'),
  })
  .refine((window) => window.startMinutes < window.endMinutes, 'O fim deve ser depois do início');

export type AvailabilityWindowInput = z.infer<typeof availabilityWindowSchema>;

export const availabilityWindowsSchema = z
  .array(availabilityWindowSchema)
  .max(70, 'Muitas janelas — no máximo 70 no total');

/** Grade semanal da agenda serializada pelo client (hidden field). */
export const availabilitySaveSchema = z.object({
  windowsJson: z.string().max(20000, 'Grade de horários muito longa'),
});

export type AvailabilitySaveInput = z.infer<typeof availabilitySaveSchema>;

/**
 * Data civil 'AAAA-MM-DD' — o regex barra o formato, o refine barra
 * datas impossíveis ('2026-02-30' vira 02/03 no Date e guardaria uma
 * linha que nunca casa com nenhum slot; roundtrip garante calendário).
 */
export const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida (use AAAA-MM-DD).')
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year!, month! - 1, day!));
    return (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month! - 1 &&
      date.getUTCDate() === day
    );
  }, 'Data inválida (não existe no calendário).');

export type DateOnlyInput = z.infer<typeof dateOnlySchema>;

/** Mensagem enviada pelo HUMANO no painel (limite do texto da Cloud API). */
export const humanReplySchema = z.object({
  body: editMessageBodySchema,
});

export type HumanReplyInput = z.infer<typeof humanReplySchema>;

/**
 * Telefone de contato (CRM): aceita formato livre — máscaras BR, DDI,
 * espaços — porque o usuário digita solto; a action normaliza com
 * onlyDigits e o banco guarda SÓ os dígitos (10-13). Vazio limpa.
 */
export const contactPhoneSchema = z
  .string()
  .trim()
  .max(30, 'Telefone muito longo')
  .refine((value) => value === '' || /^\d{10,11}$/.test(value.replace(/\D/g, '')), {
    message: 'Telefone inválido — use o DDD, ex.: (11) 99999-8888.',
  });

/** Campos editáveis do contato (CRUD manual do painel — Fase 9). */
export const contactFieldsSchema = z.object({
  name: z.string().trim().min(2, 'Informe o nome').max(120, 'Nome muito longo'),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .refine((value) => value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value), {
      message: 'Email inválido',
    }),
  phone: contactPhoneSchema,
  type: z.enum(['LEAD', 'CLIENT'], { message: 'Tipo inválido' }),
  notes: z.string().trim().max(2000, 'Anotações muito longas').optional(),
});

export type ContactFieldsInput = z.infer<typeof contactFieldsSchema>;

/** Criação manual de contato: mesmos campos + id do contato no update. */
export const contactCreateSchema = contactFieldsSchema;
export type ContactCreateInput = z.infer<typeof contactCreateSchema>;

export const contactUpdateSchema = contactFieldsSchema.extend({
  contactId: uuidSchema,
});
export type ContactUpdateInput = z.infer<typeof contactUpdateSchema>;

/** Geração de perfil por IA: apenas o id (posse revalidada no servidor). */
export const contactProfileSchema = z.object({
  contactId: uuidSchema,
});
export type ContactProfileInput = z.infer<typeof contactProfileSchema>;

/** URL completa de um site (http/https), até 2000 chars. */
export const siteUrlSchema = z
  .string()
  .trim()
  .max(2000, 'URL muito longa')
  .pipe(z.string().url('Informe uma URL válida (ex.: https://minhaloja.com.br)'))
  .refine(
    (value) => value.startsWith('https://') || value.startsWith('http://'),
    'A URL deve começar com http:// ou https://',
  );

/** Análise de site: só a URL (o servidor baixa a página). */
export const siteAnalyzeSchema = z.object({ url: siteUrlSchema });

/** Criação do site na biblioteca: url + kind + oferta escolhida. */
export const siteCreateSchema = z.object({
  url: siteUrlSchema,
  kind: z.enum(['ECOMMERCE', 'COMPANY'], { message: 'Tipo inválido' }),
  /** URL da oferta escolhida — revalidada contra a análise no servidor. */
  offerUrl: z.string().trim().max(2000).optional(),
  /** Link manual (quando a análise não encontra candidatos): o site entra
   * na biblioteca com uma oferta PAGE criada pelo próprio dono. */
  manualOfferName: z.string().trim().min(2, 'Informe um nome').max(300).optional(),
  manualOfferUrl: siteUrlSchema.optional(),
  manualOfferPrice: z.string().trim().max(100, 'Preço muito longo').optional(),
});

/** Escolher uma oferta candidata como destaque de um site já salvo. */
export const chooseSiteOfferSchema = z.object({
  siteId: uuidSchema,
  offerId: uuidSchema,
});

/** Adicionar um link manual (produto/página/URL externa) a um site salvo. */
export const siteOfferManualSchema = z.object({
  siteId: uuidSchema,
  name: z.string().trim().min(2, 'Informe um nome').max(300, 'Nome muito longo'),
  url: siteUrlSchema,
  priceLabel: z.string().trim().max(100, 'Preço muito longo').optional(),
});

/** Nome de template aprovado na Meta (lowercase_underscore — o formato
 * exigido pela própria Meta na criação). */
export const whatsappTemplateNameSchema = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9_]{0,511}$/, 'Nome de template inválido (ex.: oferta_do_dia)');

/** Agendamento de campanha de WhatsApp (Fase 9). */
export const whatsappCampaignScheduleSchema = z.object({
  /** CSV de uuids dos contatos selecionados — posse revalidada
   * tenant-scoped no servidor (ids de outro tenant são descartados). */
  contactIds: z.string().trim().min(1, 'Selecione ao menos um contato'),
  /** Oferta escolhida (SiteOffer do tenant — revalidada no servidor);
   * '' = campanha sem link (envia só o texto). */
  offerId: uuidSchema.optional().or(z.literal('')),
  content: z
    .string()
    .trim()
    .min(1, 'Escreva o texto da mensagem')
    .max(900, 'Texto muito longo (máx. 900 caracteres)'),
  templateName: whatsappTemplateNameSchema.optional().or(z.literal('')),
  templateLanguage: z.enum(['pt_BR', 'en_US', 'es_ES']).optional(),
  /** 'YYYY-MM-DD' e 'HH:MM' em Brasília — validados no servidor. */
  scheduleDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida'),
  scheduleTime: z.string().regex(/^\d{2}:\d{2}$/, 'Horário inválido'),
  consent: z.literal('on', {
    message: 'É preciso confirmar o consentimento dos contatos (LGPD)',
  }),
});

/** Cancelamento de campanha (só SCHEDULED). */
export const cancelCampaignSchema = z.object({ campaignId: uuidSchema });

/** Edição de campanha de WhatsApp AGENDADA (antes do envio): link
 * (pode ser removido), texto, template e agendamento. O consentimento
 * foi dado na criação e não se repete aqui. */
export const whatsappCampaignUpdateSchema = z.object({
  campaignId: uuidSchema,
  /** Oferta escolhida — '' remove o link (envio segue sem oferta). */
  offerId: uuidSchema.optional().or(z.literal('')),
  content: z
    .string()
    .trim()
    .min(1, 'Escreva o texto da mensagem')
    .max(900, 'Texto muito longo (máx. 900 caracteres)'),
  templateName: whatsappTemplateNameSchema.optional().or(z.literal('')),
  templateLanguage: z.enum(['pt_BR', 'en_US', 'es_ES']).optional(),
  /** 'YYYY-MM-DD' e 'HH:MM' em Brasília — validados no servidor. */
  scheduleDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida'),
  scheduleTime: z.string().regex(/^\d{2}:\d{2}$/, 'Horário inválido'),
});
