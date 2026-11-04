/** "1 conexão ativa" × "0/2 conexões ativas" (pt-BR) — usado pelo contador da landing. */
export function connectionLabel(value: number): string {
  return value === 1 ? 'conexão ativa' : 'conexões ativas';
}
