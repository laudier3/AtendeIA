import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';

/**
 * Hash e verificação de senhas — argon2id (recomendação OWASP).
 *
 * Compartilhado entre a aplicação e o seed: o formato do hash é estável
 * e a verificação funciona para hashes antigos. Nunca armazenar senha
 * em texto puro (spec §6).
 */

/**
 * Gera o hash de uma senha.
 *
 * O algoritmo padrão do @node-rs/argon2 já é argon2id — o enum
 * `Algorithm` não pode ser referenciado como valor com
 * `verbatimModuleSyntax`, então os parâmetros OWASP são passados
 * explícitos e o algoritmo é garantido por teste (prefixo $argon2id$).
 */
export async function hashPassword(password: string): Promise<string> {
  return argon2Hash(password, {
    memoryCost: 19456, // ~19 MiB (parâmetros OWASP)
    timeCost: 2,
    parallelism: 1,
  });
}

/** Compara uma senha em texto puro com um hash armazenado. */
export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2Verify(hash, password);
  } catch {
    // Hash malformado/desconhecido — nunca autenticar.
    return false;
  }
}
