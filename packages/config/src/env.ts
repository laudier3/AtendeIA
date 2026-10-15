import { config as loadDotenv } from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * O CLI do Prisma 7 não carrega `.env` automaticamente e `npm -w <pkg>` roda
 * com cwd = diretório do package. Esta função sobe a árvore a partir do cwd
 * até encontrar o `.env` (que vive na raiz do monorepo) e carrega o primeiro.
 */
export function loadEnvFile(cwd: string = process.cwd()): void {
  let dir = path.resolve(cwd);
  for (let i = 0; i < 4; i++) {
    const candidate = path.join(dir, '.env');
    if (fs.existsSync(candidate)) {
      loadDotenv({ path: candidate });
      return;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_URL: z.string().url('APP_URL deve ser uma URL válida'),
  NEXT_PUBLIC_APP_URL: z.string().url().optional(),
  DATABASE_URL: z.string('DATABASE_URL é obrigatória'),
  REDIS_URL: z.string('REDIS_URL é obrigatória'),
  // Integrações das fases futuras: opcionais até a fase que as implementa,
  // que então as move para obrigatórias.
  AUTH_SECRET: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  // Chave PÚBLICA da Stripe (pk_...): vai ao client para o Embedded
  // Checkout (@stripe/react-stripe-js). Sem ela o checkout embutido não
  // renderiza — a action de assinar devolve o erro honesto.
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  // Remetente verificado no Resend ("smartatende <atendimento@dominio.com>").
  // Mailer só opera com KEY e FROM juntos (degradação honesta caso falte).
  // Vazio = ausente: o `.env` pode manter `RESEND_FROM=` como placeholder
  // sem quebrar o parseEnv até o usuário preencher.
  RESEND_FROM: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().min(3, 'RESEND_FROM deve conter um remetente válido').optional(),
  ),
  WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().optional(),
  // Evolution API (WhatsApp via QR Code — alternativa à Cloud API da Meta).
  // URL base sem barra final (ex.: https://evo.exemplo.com) + apikey global
  // da Evolution (gerenciamento de instâncias). Vazio = ausente: mantém o
  // placeholder no `.env` sem quebrar o boot até o usuário configurar; sem
  // os dois, o card do Evolution fica desabilitado com aviso honesto.
  EVOLUTION_API_URL: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().url('EVOLUTION_API_URL deve ser uma URL válida').optional(),
  ),
  EVOLUTION_API_KEY: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().optional(),
  ),
  // Com APP_ID+APP_SECRET: webhook automático, descoberta estável (debug_token
  // com app token) e o login "Entrar com Facebook" (OAuth).
  WHATSAPP_APP_ID: z.string().optional(),
  WHATSAPP_APP_SECRET: z.string().optional(),
  // Login com Google (OIDC): ID+SECRET do OAuth client (Google Cloud
  // Console). Com os dois, o botão "Continuar com Google" aparece no
  // login e a vinculação fica disponível no perfil.
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  // Chat de IA (Fase 3): provider OpenAI-compatible (DeepSeek por padrão,
  // OpenAI via AI_PROVIDER=openai) e modelo default. Opcionais: sem chave
  // o chat degrada para o fallback honesto.
  AI_PROVIDER: z.enum(['openai', 'deepseek']).optional(),
  AI_MODEL: z.string().optional(),
  DEEPSEEK_API_KEY: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Valida as variáveis de ambiente no boot da aplicação.
 * Se uma variável obrigatória estiver faltando, lança com a lista clara
 * dos problemas — a aplicação deve falhar no startup, nunca rodar às cegas.
 */
export function parseEnv(raw: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(raiz)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Variáveis de ambiente inválidas:\n${issues}`);
  }
  // Em produção a cripto do projeto (token WhatsApp em AES-GCM, OAuth
  // state, chave PIX do afiliado, cookie de indicação) deriva de
  // AUTH_SECRET — boot sem ele significaria rodar com essas
  // funcionalidades quebradas em silêncio. O deploy.sh sempre gera.
  if (result.data.NODE_ENV === 'production' && !result.data.AUTH_SECRET) {
    throw new Error('Variáveis de ambiente inválidas:\n  - AUTH_SECRET: obrigatória em produção');
  }
  return result.data;
}

/** Carrega o `.env` mais próximo e valida o ambiente resultante. */
export function getEnv(): Env {
  loadEnvFile();
  return parseEnv();
}
