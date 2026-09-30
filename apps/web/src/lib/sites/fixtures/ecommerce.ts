// ─── Fixtures HTML para testes e2e — Fase 9 ────────────────────────
// Servidas pela rota /api/e2e/fixtures/site (gated em E2E_FIXTURES=1) e
// usadas nos testes do analyzer e do guard SSRF. Imitam páginas reais o
// bastante para o extrator heurístico: JSON-LD, og:* e links de produto
// (ecommerce) ou nav institucional com og:* (empresa).

/** Shopify-like: ItemList JSON-LD com 2 produtos + og:product + cards. */
export const ECOMMERCE_FIXTURE_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<title>Loja do Teste — Tênis e Camisetas</title>
<meta property="og:type" content="product">
<meta property="og:title" content="Tênis Runner Pro">
<meta property="og:url" content="/products/tenis-runner-pro">
<meta property="og:image" content="/images/tenis-runner.jpg">
<meta property="og:product:price:amount" content="249.90">
<meta property="og:product:price:currency" content="BRL">
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "ItemList",
  "itemListElement": [
    {
      "@type": "ListItem",
      "position": 1,
      "item": {
        "@type": "Product",
        "name": "Tênis Runner Pro",
        "url": "/products/tenis-runner-pro",
        "image": "/images/tenis-runner.jpg",
        "offers": { "@type": "Offer", "price": "249.90", "priceCurrency": "BRL" }
      }
    },
    {
      "@type": "ListItem",
      "position": 2,
      "item": {
        "@type": "Product",
        "name": "Camiseta Algodão Premium",
        "url": "/products/camiseta-algodao-premium",
        "image": "/images/camiseta.jpg",
        "offers": { "@type": "Offer", "price": "79.90", "priceCurrency": "BRL" }
      }
    }
  ]
}
</script>
</head>
<body>
<header><nav><a href="/products/tenis-runner-pro">Tênis Runner Pro</a></nav></header>
<main>
  <article class="product-card">
    <a href="/products/tenis-runner-pro"><img src="/images/tenis-runner.jpg" alt="Tênis Runner Pro"></a>
    <span class="price">R$ 249,90</span>
  </article>
  <article class="product-card">
    <a href="/products/camiseta-algodao-premium"><img src="/images/camiseta.jpg" alt="Camiseta Algodão Premium"></a>
    <span class="price">R$ 79,90</span>
  </article>
</main>
</body>
</html>`;

/** Institucional: og:* completos e nav — nenhum sinal de produto. */
export const COMPANY_FIXTURE_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<title>Construtora Horizonte — Imóveis de alto padrão</title>
<meta property="og:type" content="website">
<meta property="og:title" content="Construtora Horizonte">
<meta property="og:description" content="Empreendimentos de alto padrão em São Paulo.">
<meta property="og:image" content="/images/hero.jpg">
</head>
<body>
<header><nav>
<a href="/sobre">Sobre nós</a>
<a href="/empreendimentos">Empreendimentos</a>
<a href="/contato">Contato</a>
</nav></header>
<main><h1>Construtora Horizonte</h1><p>Há 20 anos construindo o futuro.</p></main>
</body>
</html>`;
