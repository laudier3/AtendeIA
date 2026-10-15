// ─── Extração de URL do texto — puro, seguro para client ───────────
// Detecta a primeira URL http(s) de um texto livre (mensagens/assuntos
// de campanha). Pontuação de frase colada na URL fica de fora e o
// resultado é normalizado pelo construtor de URL.

/** Extrai a primeira URL http(s) do texto. Pontuação de frase colada na
 * URL (vírgula, ponto, parêntese) fica de fora. */
export function extractFirstUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>"'“”]+/i);
  if (!match) return null;
  let candidate = match[0];
  // Trailing de frases colado: .,;:!?)]}’” ›
  candidate = candidate.replace(/[.,;:!?)\]}"'’›]+$/u, '');
  if (!candidate) return null;
  try {
    return new URL(candidate).href;
  } catch {
    return null;
  }
}
