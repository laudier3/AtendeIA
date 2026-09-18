import 'server-only';

/**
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

// Implementação e política em `rate-limit-service.ts` (worker-safe, sem
// server-only) — este módulo só re-exporta para o servidor Next.
export * from './rate-limit-service';

export {
  AUTH_MAX_FAILURES,
  AUTH_WINDOW_SECONDS,
  AuthRateLimitError,
  CAMPAIGN_WINDOW_SECONDS,
  EMAIL_RATE_LIMITS,
  EMAIL_VERIFY_WINDOW_SECONDS,
  PASSWORD_RESET_WINDOW_SECONDS,
  RESET_TOKEN_WINDOW_SECONDS,
} from './rate-limit-core';
