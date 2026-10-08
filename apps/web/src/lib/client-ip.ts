/**
 * IP do cliente para rate limit e auditoria. Módulo PURO (sem server-only
 * nem banco) para ser testável em unit tests — auth.ts re-exporta.
 *
 * Em produção, o request chega via proxy (nginx com
 * `$proxy_add_x_forwarded_for`, que APPENDA o peer direto ao fim da
 * cadeia): o ÚLTIMO entry é o único que o cliente não controla
 * (anti-bypass de rate limit por XFF forjado — o primeiro entry vem do
 * próprio cliente e era o que o código usava antes).
 *
 * Com `real_ip_header CF-Connecting-IP` + `set_real_ip_from` (ranges do
 * Cloudflare no nginx da VPS), o `$remote_addr` do nginx já é o cliente
 * real atrás do CF — o último entry do XFF vira o IP de verdade e a
 * granularidade por IP dos limites é preservada. Ataque direto à origem
 * cai no próprio IP do atacante (nunca num IP forjado).
 */
export async function getClientIp(): Promise<string> {
  const { headers } = await import('next/headers');
  const headerList = await headers();
  const forwarded = headerList.get('x-forwarded-for');
  if (forwarded) {
    const entries = forwarded
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    // Último entry = peer direto visto pelo nginx (único não forjável).
    const last = entries[entries.length - 1];
    if (last) return last;
  }
  return headerList.get('x-real-ip') ?? 'unknown';
}
