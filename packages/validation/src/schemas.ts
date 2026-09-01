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
