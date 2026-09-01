/** Preço em centavos → moeda brasileira ("R$ 99,00"). */
export function formatPrice(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
