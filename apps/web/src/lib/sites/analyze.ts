// ─── Análise de site — Fase 9 ──────────────────────────────────────
// Orquestração única: guard SSRF → fetch → detecção de plataforma →
// extração (produtos OU páginas) → classificação. A UI mostra o
// resultado como preview ANTES de salvar; nada aqui grava no banco.

import type { SafeFetchSiteOptions } from '@/lib/sites/ssrf-guard';
import { safeFetchSiteHtml } from '@/lib/sites/ssrf-guard';
import { detectSiteKind, type SiteKind } from '@/lib/sites/classify';
import { extractCompanyMeta, extractCompanyPages, type CompanyPage } from '@/lib/sites/company';
import { detectPlatform, type SitePlatform } from '@/lib/sites/platform';
import { extractProductCandidates, type ProductCandidate } from '@/lib/sites/products';

export type SiteAnalysis = {
  /** URL final após redirects (o que o usuário digitou pode ter mudado). */
  url: string;
  kind: SiteKind;
  platform: SitePlatform | null;
  title: string | null;
  description: string | null;
  imageUrl: string | null;
  products: ProductCandidate[];
  pages: CompanyPage[];
};

/** Baixa e analisa a página. Lança SiteFetchError em falha de rede/guard. */
export async function analyzeSiteRaw(
  rawUrl: string,
  opts?: SafeFetchSiteOptions,
): Promise<SiteAnalysis> {
  const { finalUrl, html } = await safeFetchSiteHtml(rawUrl, opts);
  const platform = detectPlatform(html, finalUrl);
  const products = extractProductCandidates(html, finalUrl);
  const pages = extractCompanyPages(html, finalUrl);
  const meta = extractCompanyMeta(html);
  const kind = detectSiteKind({ platform, productCount: products.length, html, url: finalUrl });
  return {
    url: finalUrl,
    kind,
    platform,
    title: meta.title,
    description: meta.description,
    imageUrl: meta.imageUrl,
    // Ambos voltam preenchidos: o override de kind na UI não exige
    // re-análise para o outro tipo de oferta.
    products,
    pages,
  };
}
