import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password';

/**
 * Roundtrip de hash/verificação. Sem banco: só o argon2 nativo.
 * O prefixo garante argon2id com os parâmetros OWASP — senha nunca
 * em texto puro (spec §6).
 */
describe('password', () => {
  it('gera hash argon2id e verifica a senha correta', async () => {
    const hash = await hashPassword('Senha123');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    await expect(verifyPassword(hash, 'Senha123')).resolves.toBe(true);
  });

  it('rejeita senha incorreta', async () => {
    const hash = await hashPassword('Senha123');
    await expect(verifyPassword(hash, 'Senha124')).resolves.toBe(false);
  });

  it('nunca autentica hash malformado', async () => {
    await expect(verifyPassword('não-é-um-hash', 'Senha123')).resolves.toBe(false);
  });

  it('gera hash diferente a cada chamada (salt aleatório)', async () => {
    const [a, b] = await Promise.all([hashPassword('Senha123'), hashPassword('Senha123')]);
    expect(a).not.toBe(b);
  });
});
