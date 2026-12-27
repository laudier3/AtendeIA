/** Preço em centavos → moeda brasileira ("R$ 99,00"). */
export function formatPrice(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

/** Teto do catálogo: R$ 100.000,00 (mesmo limite do servidor). */
export const MAX_PRICE_CENTS = 10_000_000;

/**
 * Converte texto de preço digitado pelo usuário em CENTAVOS inteiros,
 * aceitando as grafias comuns no Brasil — a FONTE ÚNICA de conversão de
 * preço do sistema (forms, IA e importação).
 *
 * Regras (o último separador presente é o decimal quando houver):
 * - "99,90"   → 9990          (vírgula decimal)
 * - "99.90"   → 9990          (ponto decimal — nunca vira 99.900!)
 * - "9.990,00"→ 999000        (milhar + vírgula)
 * - "1.234,56"→ 123456        (milhar + decimal)
 * - "9990"    → 999000        (sem separador = reais inteiros)
 * - "9.990"   → 999000        (separador com 3 casas = milhar)
 * - "R$ 99,90"→ 9990          (símbolos são ignorados)
 *
 * Vazio, inválido ou acima do teto → null (a UI decide: sob consulta ou erro).
 */
export function parsePriceTextToCents(text: string): number | null {
  // Número NEGATIVO é sempre inválido: o símbolo nunca é "limpo" como se
  // fosse moeda — "-10" não pode virar R$ 10,00 (bug real reportado).
  if (text.includes('-')) return null;
  const cleaned = text.trim().replace(/[^\d.,]/g, '');
  if (cleaned === '' || !/^\d[\d.,]*$/.test(cleaned)) return null;

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized: string;

  if (lastComma === -1 && lastDot === -1) {
    // Só dígitos: reais inteiros ("9990" → R$ 9.990).
    normalized = cleaned;
  } else {
    const decimalSep = lastComma > lastDot ? ',' : '.';
    const other = decimalSep === ',' ? '.' : ',';
    const idx = cleaned.lastIndexOf(decimalSep);
    const intPart = cleaned.slice(0, idx).replace(new RegExp(`\\${other}`, 'g'), '');
    const decPart = cleaned.slice(idx + 1);
    if (decPart.length >= 3) {
      // 3+ casas após o separador → era milhar ("9.990", "99,999").
      normalized = cleaned.replace(/[.,]/g, '');
    } else {
      normalized = `${intPart}.${decPart.padEnd(2, '0')}`;
    }
  }

  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return null;
  const cents = Math.round(value * 100);
  if (cents > MAX_PRICE_CENTS) return null;
  return cents;
}
