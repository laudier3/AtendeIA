// ─── Detecção de plataforma de ecommerce — Fase 9 ──────────────────
// Heurística por assinaturas no HTML/hostname (CDNs e temas oficiais de
// cada plataforma brasileira). A ordem importa: assinaturas mais
// específicas primeiro. Nunca decide sozinho o kind — o classify.ts
// combina plataforma + JSON-LD + densidade de links de produto.

export type SitePlatform =
  'shopify' | 'nuvemshop' | 'tray' | 'vtex' | 'woocommerce' | 'loja-integrada' | 'wix';

/** Assinatura: [plataforma, sinais...] — qualquer sinal basta. */
const PLATFORM_SIGNALS: Array<[SitePlatform, string[]]> = [
  ['shopify', ['cdn.shopify.com', 'Shopify.theme', 'shopify.com/']],
  ['nuvemshop', ['cdn.nuvemshop.com.br', 'd26lpennugtm8s.cloudfront.net', 'Tiendanube']],
  ['tray', ['tray.com.br', 'TrayCommerce', 'cdn.tray.com.br']],
  ['vtex', ['vtexassets.com', 'vtex.com.br/', '__RUNTIME__']],
  ['woocommerce', ['wp-content/plugins/woocommerce', 'woocommerce.com']],
  ['loja-integrada', ['lojaintegrada.com.br', 'cdn.lojaintegrada.com.br']],
  ['wix', ['wixstatic.com', 'wix.com/']],
];

export function detectPlatform(html: string, url: string): SitePlatform | null {
  const haystack = `${html} ${url}`.toLowerCase();
  for (const [platform, signals] of PLATFORM_SIGNALS) {
    if (signals.some((signal) => haystack.includes(signal.toLowerCase()))) {
      return platform;
    }
  }
  return null;
}
