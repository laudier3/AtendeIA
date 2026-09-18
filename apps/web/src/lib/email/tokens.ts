// ─── Tokens de uso único para e-mails (verificação / reset) ─────
// Hash-only: o banco guarda apenas sha256(token); o token cru existe só no
// e-mail enviado (LGPD, spec §31). Single-use com claim atômico: findUnique
// para devolver o userId + updateMany condicionado a `usedAt: null` para
// garantir que, em corrida, apenas um processo consuma o token.
// Puro (sem prisma/server-only): o delegate vem por parâmetro, então o
// bundle do worker pode importar este arquivo sem dependência de framework.

import { createHash, randomBytes } from 'node:crypto';

/** Formato estrutural comum aos models de token (verificação e reset). */
export interface TokenRow {
  userId: string;
  usedAt: Date | null;
  expiresAt: Date;
}

/** Subconjunto do delegate Prisma usado pelo claim (compatível estruturalmente). */
export interface TokenDelegate {
  findUnique(args: { where: { tokenHash: string } }): Promise<TokenRow | null>;
  updateMany(args: {
    where: { tokenHash: string; usedAt: null; expiresAt: { gt: Date } };
    data: { usedAt: Date };
  }): Promise<{ count: number }>;
}

/** sha256 em hex — mesmo esquema do hash de sessão (lib/auth.ts). */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Token aleatório url-safe (32 bytes → ~43 chars, base64url). */
export function generateEmailToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Expirado quando agora >= expiresAt. */
export function isExpired(expiresAt: Date, now: Date = new Date()): boolean {
  return expiresAt.getTime() <= now.getTime();
}

/** sha256 do e-mail normalizado — chave de opt-out/consentimento (LGPD). */
export function emailHash(email: string): string {
  return hashToken(email.trim().toLowerCase());
}

/**
 * Consome um token de forma corrida-segura.
 * Devolve o userId do vencedor, ou null se o token não existe, expirou,
 * já foi usado ou perdeu a corrida do updateMany.
 */
export async function claimToken(
  delegate: TokenDelegate,
  tokenHash: string,
): Promise<string | null> {
  const row = await delegate.findUnique({ where: { tokenHash } });
  if (!row || row.usedAt || isExpired(row.expiresAt)) {
    return null;
  }

  const { count } = await delegate.updateMany({
    where: { tokenHash, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  });
  return count === 1 ? row.userId : null;
}
