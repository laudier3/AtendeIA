import type { Redis } from 'ioredis';
import { createRedisConnection } from './redis';
import {
  AUTH_WINDOW_SECONDS,
  AuthRateLimitError,
  authRateLimitKeys,
  CAMPAIGN_WINDOW_SECONDS,
  campaignRateLimitKey,
  checkRateLimit,
  EMAIL_RATE_LIMITS,
  emailVerifyRateLimitKeys,
  EMAIL_VERIFY_WINDOW_SECONDS,
  PASSWORD_RESET_WINDOW_SECONDS,
  passwordResetRateLimitKeys,
  recordRateLimitFailure,
  RESET_TOKEN_WINDOW_SECONDS,
  resetRateLimit,
  resetTokenRateLimitKey,
  WHATSAPP_REPLY_RATE_LIMIT,
  WHATSAPP_REPLY_WINDOW_SECONDS,
  whatsappReplyRateLimitKey,
  evolutionReplyRateLimitKey,
  type RateLimitScope,
  type RateLimitStore,
} from './rate-limit-core';

/**
 * Implementação do rate limit sobre Redis com fallback em memória.
 * Separada de `rate-limit.ts` (que só re-exporta com `server-only`) para o
 * bundle do worker poder importar SEM server-only — o worker de respostas
 * do WhatsApp usa `checkWhatsAppReplyRateLimit` daqui.
 *
 * Rate limit de autenticação (spec §30): 5 falhas por 15 min, por e-mail
 * e por IP, com chaves separadas para login e registro.
 *
 * Falha SUAVE: se o Redis estiver indisponível, o fluxo degrada para um
 * store em memória (por processo) com aviso alto no log — a proteção
 * contra brute force continua existindo (mesma janela/limite) e o
 * cadastro/login não ficam bloqueados por uma dependência fora do ar.
 * Em produção multi-instância o Redis é obrigatório (healthcheck no
 * compose); o fallback protege o caso single-instance e o dev local.
 */

let connection: Redis | null = null;

/** Store em memória (por processo) usado quando o Redis está fora. */
class MemoryRateLimitStore implements RateLimitStore {
  private counters = new Map<string, { count: number; expiresAt: number }>();

  private get(key: string) {
    const entry = this.counters.get(key);
    if (entry && entry.expiresAt > Date.now()) return entry;
    this.counters.delete(key);
    return null;
  }

  async mget(...keys: string[]): Promise<(string | null)[]> {
    return keys.map((key) => {
      const entry = this.get(key);
      return entry ? String(entry.count) : null;
    });
  }

  async incr(key: string): Promise<number> {
    const entry = this.get(key);
    if (entry) {
      entry.count += 1;
      return entry.count;
    }
    this.counters.set(key, { count: 1, expiresAt: Date.now() + AUTH_WINDOW_SECONDS * 1000 });
    return 1;
  }

  async expire(key: string, seconds: number): Promise<number> {
    const entry = this.counters.get(key);
    if (entry) entry.expiresAt = Date.now() + seconds * 1000;
    return 1;
  }

  async del(...keys: string[]): Promise<number> {
    for (const key of keys) this.counters.delete(key);
    return keys.length;
  }
}

const memoryStore = new MemoryRateLimitStore();

/**
 * Executa a operação no Redis e, se a infraestrutura falhar (fora do ar,
 * URL ausente), repete no store em memória. Limite legítimo estourado
 * (AuthRateLimitError) SEMPRE propaga — degradar nunca libera bloqueio.
 */
async function runWithFallback<T>(operation: (store: RateLimitStore) => Promise<T>): Promise<T> {
  const url = process.env.REDIS_URL;
  if (!url) {
    console.warn('[rate-limit] REDIS_URL ausente — rate limit em memória (por processo).');
    return operation(memoryStore);
  }
  connection ??= createRedisConnection(url);
  try {
    return await operation(connection);
  } catch (error) {
    if (error instanceof AuthRateLimitError) throw error;
    if (error instanceof FixedWindowRateLimitError) throw error;
    console.warn(
      '[rate-limit] Redis indisponível — degradando para rate limit em memória (por processo):',
      error,
    );
    return operation(memoryStore);
  }
}

/** Limite de janela fixa estourado (ex.: chat de IA por usuário). */
export class FixedWindowRateLimitError extends Error {
  constructor(limit: number) {
    super(`Limite de ${limit} requisições neste período atingido. Tente novamente em instantes.`);
    this.name = 'FixedWindowRateLimitError';
  }
}

/**
 * Janela fixa genérica (spec §30): 1ª requisição abre a janela, as
 * seguintes contam; acima do limite lança FixedWindowRateLimitError.
 * Degradação para memória NUNCA libera um bloqueio legítimo.
 */
export async function enforceFixedWindowRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<void> {
  await runWithFallback(async (store) => {
    const count = await store.incr(key);
    if (count === 1) await store.expire(key, windowSeconds);
    if (count > limit) throw new FixedWindowRateLimitError(limit);
  });
}

/** Bloqueia se e-mail OU IP já estouraram o limite. */
export async function checkAuthRateLimit(
  scope: RateLimitScope,
  email: string,
  ip: string,
): Promise<void> {
  await runWithFallback((store) => checkRateLimit(store, authRateLimitKeys(scope, email, ip)));
}

/** Registra uma tentativa falha (nunca derruba o fluxo de login). */
export async function recordAuthFailure(
  scope: RateLimitScope,
  email: string,
  ip: string,
): Promise<void> {
  try {
    await runWithFallback((store) =>
      recordRateLimitFailure(store, authRateLimitKeys(scope, email, ip)),
    );
  } catch (error) {
    console.error('[rate-limit] falha ao registrar tentativa:', error);
  }
}

/** Limpa os contadores após autenticação bem-sucedida. */
export async function resetAuthFailures(
  scope: RateLimitScope,
  email: string,
  ip: string,
): Promise<void> {
  try {
    await runWithFallback((store) => resetRateLimit(store, authRateLimitKeys(scope, email, ip)));
  } catch (error) {
    console.error('[rate-limit] falha ao limpar contadores:', error);
  }
}

// ─── Rate limits da Fase 8 (janela fixa genérica) ─────────────────
// As chaves vivem no core (rate-limit-core.ts, testável sem Redis) —
// aqui só a política de janela/limite sobre elas.

/**
 * Pedido de recuperação de senha (spec §30): 3 por e-mail/IP em 15 min.
 * Conta ANTES de saber se o e-mail existe — o limite protege a consulta.
 */
export async function checkPasswordResetRateLimit(email: string, ip: string): Promise<void> {
  for (const key of passwordResetRateLimitKeys(email, ip)) {
    await enforceFixedWindowRateLimit(
      key,
      EMAIL_RATE_LIMITS.passwordReset,
      PASSWORD_RESET_WINDOW_SECONDS,
    );
  }
}

/** Reenvio do e-mail de confirmação: 3 por e-mail/IP em 15 min. */
export async function checkEmailVerifyRateLimit(email: string, ip: string): Promise<void> {
  for (const key of emailVerifyRateLimitKeys(email, ip)) {
    await enforceFixedWindowRateLimit(
      key,
      EMAIL_RATE_LIMITS.emailVerify,
      EMAIL_VERIFY_WINDOW_SECONDS,
    );
  }
}

/**
 * Anti brute-force no submit do token de reset (spec §7): 5 tentativas
 * por token em 15 min. Chama depois do parse — um token inválido mal
 * formatado não queima tentativas do token alvo.
 */
export async function checkResetTokenRateLimit(tokenHash: string): Promise<void> {
  await enforceFixedWindowRateLimit(
    resetTokenRateLimitKey(tokenHash),
    EMAIL_RATE_LIMITS.resetTokenAttempts,
    RESET_TOKEN_WINDOW_SECONDS,
  );
}

/** Disparos de campanha por tenant: 5 por hora (spec §30). */
export async function checkCampaignRateLimit(tenantId: string): Promise<void> {
  await enforceFixedWindowRateLimit(
    campaignRateLimitKey(tenantId),
    EMAIL_RATE_LIMITS.campaignsPerHour,
    CAMPAIGN_WINDOW_SECONDS,
  );
}

/**
 * Respostas automáticas da IA no WhatsApp (Fase 4): 30 por conexão em
 * 10 min — um cliente pode floodar a IA; o limite protege o custo do
 * LLM e a cota do Graph. Estourou → a resposta daquela mensagem é pulada
 * (o humano vê a conversa no painel e a próxima janela libera).
 */
export async function checkWhatsAppReplyRateLimit(connectionId: string): Promise<void> {
  await enforceFixedWindowRateLimit(
    whatsappReplyRateLimitKey(connectionId),
    WHATSAPP_REPLY_RATE_LIMIT,
    WHATSAPP_REPLY_WINDOW_SECONDS,
  );
}

/**
 * Respostas automáticas da IA via Evolution (QR): mesmo teto/escopo da
 * Meta, chave separada por instância — o limite protege o custo do LLM
 * em QUALQUER canal (espec: nunca remover a proteção existente).
 */
export async function checkEvolutionReplyRateLimit(instanceId: string): Promise<void> {
  await enforceFixedWindowRateLimit(
    evolutionReplyRateLimitKey(instanceId),
    WHATSAPP_REPLY_RATE_LIMIT,
    WHATSAPP_REPLY_WINDOW_SECONDS,
  );
}
