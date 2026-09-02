import { z } from 'zod';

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
const passwordRule = z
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

/** Assinatura de plano: apenas o código — o preço NUNCA vem do client. */
export const subscribePlanSchema = z.object({
  planCode: z.string().trim().min(1, 'Informe o plano').max(40, 'Plano inválido'),
});

export type SubscribePlanInput = z.infer<typeof subscribePlanSchema>;

/** Conexão com a WhatsApp Cloud API: ids numéricos da Meta + secrets. */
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
  verifyToken: z
    .string()
    .trim()
    .min(8, 'O token de verificação precisa de pelo menos 8 caracteres')
    .max(128, 'O token de verificação pode ter no máximo 128 caracteres'),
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
