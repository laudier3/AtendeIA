/**
 * Mascaramento de nomes de indicados (spec §23): o afiliado vê apenas o
 * primeiro nome + "****" — nunca o nome completo nem CPF/telefone/endereço
 * do cliente indicado.
 */

export function maskReferredName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '—';
  const first = trimmed.split(/\s+/)[0] ?? trimmed;
  return `${first} ****`;
}
