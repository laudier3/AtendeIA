/**
 * Unit da prévia de links (Feature 3): parser puro de metadados OG
 * (fallbacks twitter:* e <title>), resolução de imagem relativa e o
 * extrator de URL do texto. Sem rede — o fetch/guard/rate limit ficam
 * nos testes de integração/segurança.
 */
import { describe, expect, it } from 'vitest';

import { extractFirstUrl, parsePreviewMeta } from './link-preview';

const OG_PAGE = `<!doctype html><html><head>
  <title>Título do navegador</title>
  <meta property="og:title" content="Tênis Runner Pro" />
  <meta property="og:description" content="Corra mais rápido." />
  <meta property="og:image" content="/images/tenis-runner.jpg" />
  <meta property="og:site_name" content="Loja Exemplo" />
</head><body></body></html>`;

describe('parsePreviewMeta', () => {
  it('extrai og:title/description/image/site_name e resolve imagem relativa', () => {
    const meta = parsePreviewMeta(OG_PAGE, 'https://loja.example/produtos/tenis');
    expect(meta).toEqual({
      url: 'https://loja.example/produtos/tenis',
      title: 'Tênis Runner Pro',
      description: 'Corra mais rápido.',
      imageUrl: 'https://loja.example/images/tenis-runner.jpg',
      siteName: 'Loja Exemplo',
    });
  });

  it('fallback twitter:* quando não há og:*', () => {
    const meta = parsePreviewMeta(
      `<head>
        <meta name="twitter:title" content="Card do Twitter" />
        <meta name="twitter:description" content="Descrição via card." />
        <meta name="twitter:image" content="https://cdn.example/card.jpg" />
      </head>`,
      'https://site.example',
    );
    expect(meta.title).toBe('Card do Twitter');
    expect(meta.description).toBe('Descrição via card.');
    expect(meta.imageUrl).toBe('https://cdn.example/card.jpg');
  });

  it('sem og/twitter: <title> e meta description entram como último recurso', () => {
    const meta = parsePreviewMeta(
      `<head>
        <title>Página simples</title>
        <meta name="description" content="Sem Open Graph por aqui." />
      </head>`,
      'https://site.example/pagina',
    );
    expect(meta.title).toBe('Página simples');
    expect(meta.description).toBe('Sem Open Graph por aqui.');
    expect(meta.imageUrl).toBeNull();
    expect(meta.siteName).toBe('site.example'); // hostname como siteName
  });

  it('sem nada: title/description/image nulos, siteName = hostname', () => {
    const meta = parsePreviewMeta('<html><body>oi</body></html>', 'https://x.example/a');
    expect(meta.title).toBeNull();
    expect(meta.description).toBeNull();
    expect(meta.imageUrl).toBeNull();
    expect(meta.siteName).toBe('x.example');
  });

  it('promove imagem http → https (mixed content) e recusa protocolos exóticos', () => {
    const meta = parsePreviewMeta(
      '<head><meta property="og:image" content="http://cdn.example/velha.jpg" /></head>',
      'https://site.example',
    );
    expect(meta.imageUrl).toBe('https://cdn.example/velha.jpg');

    const file = parsePreviewMeta(
      '<head><meta property="og:image" content="file:///etc/passwd" /></head>',
      'https://site.example',
    );
    expect(file.imageUrl).toBeNull();
  });

  it('corta title em 300 e description em 500 caracteres', () => {
    const meta = parsePreviewMeta(
      `<head>
        <meta property="og:title" content="${'T'.repeat(400)}" />
        <meta property="og:description" content="${'D'.repeat(600)}" />
      </head>`,
      'https://site.example',
    );
    expect(meta.title).toHaveLength(300);
    expect(meta.description).toHaveLength(500);
  });

  it('og:image vazio cai para og:image:secure_url', () => {
    const meta = parsePreviewMeta(
      `<head>
        <meta property="og:image" content="" />
        <meta property="og:image:secure_url" content="https://cdn.example/segura.jpg" />
      </head>`,
      'https://site.example',
    );
    expect(meta.imageUrl).toBe('https://cdn.example/segura.jpg');
  });
});

describe('extractFirstUrl', () => {
  it('nada → null', () => {
    expect(extractFirstUrl('')).toBeNull();
    expect(extractFirstUrl('Só texto, sem link.')).toBeNull();
  });

  it('pega a primeira URL entre várias', () => {
    expect(extractFirstUrl('Veja https://a.example/1 e https://b.example/2 também')).toBe(
      'https://a.example/1',
    );
  });

  it('ignora pontuação de frase colada na URL', () => {
    expect(extractFirstUrl('Confira https://a.example/produto, é ótimo.')).toBe(
      'https://a.example/produto',
    );
    // href normaliza o path (percent-encoding) — o detector devolve href.
    expect(extractFirstUrl('Veja (https://a.example/página).')).toBe(
      'https://a.example/p%C3%A1gina',
    );
  });

  it('aceita http e preserva query/caminho', () => {
    expect(extractFirstUrl('http://a.example/p?x=1&y=2')).toBe('http://a.example/p?x=1&y=2');
  });

  it('sequência que não vira URL → null', () => {
    expect(extractFirstUrl('https://')).toBeNull();
  });
});
