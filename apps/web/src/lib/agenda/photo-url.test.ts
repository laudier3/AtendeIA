/**
 * Validação de link de foto — unidade pura (mesmas regras no client e no
 * server). Cobre: https normal, http só para hosts locais de teste,
 * rejeição de esquemas não-http (javascript:/data:), credenciais
 * embutidas, limite de tamanho e a heurística de página HTML.
 */

import { describe, expect, it } from 'vitest';

import {
  PHOTO_LINK_HINT,
  PHOTO_URL_MAX_LENGTH,
  looksLikePageUrl,
  validatePhotoUrl,
} from '@/lib/agenda/photo-url';

describe('validatePhotoUrl', () => {
  it('aceita https com extensão de imagem e devolve a URL normalizada', () => {
    const result = validatePhotoUrl('  https://exemplo.com/fotos/dra.jpg?size=100  ');
    expect(result).toEqual({ ok: true, url: 'https://exemplo.com/fotos/dra.jpg?size=100' });
  });

  it('aceita http apenas para localhost/127.0.0.1 (fixtures de dev/e2e)', () => {
    expect(validatePhotoUrl('http://localhost:3100/api/e2e/fixtures/photo').ok).toBe(true);
    expect(validatePhotoUrl('http://127.0.0.1/foto.png').ok).toBe(true);
  });

  it('rejeita http para hosts externos (mixed content em produção)', () => {
    const result = validatePhotoUrl('http://exemplo.com/foto.png');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/https/);
    }
  });

  it('rejeita esquemas que não são http/https (javascript:, data:)', () => {
    for (const value of ['javascript:alert(1)', 'data:image/png;base64,AAA', 'ftp://x.com/a.png']) {
      expect(validatePhotoUrl(value).ok).toBe(false);
    }
  });

  it('rejeita credenciais embutidas na URL', () => {
    const result = validatePhotoUrl('https://usuario:senha@exemplo.com/foto.png');
    expect(result.ok).toBe(false);
  });

  it('rejeita link vazio e link acima do limite', () => {
    expect(validatePhotoUrl('').ok).toBe(false);
    expect(validatePhotoUrl('https://exemplo.com/' + 'a'.repeat(PHOTO_URL_MAX_LENGTH)).ok).toBe(
      false,
    );
  });

  it('aceita https sem extensão de imagem (o teste definitivo é a prévia)', () => {
    // Páginas do tipo "servidor devolve imagem sem .jpg" existem — a
    // validação de formato não pode bloquear; quem decide é o <img>.
    expect(validatePhotoUrl('https://cdn.exemplo.com/imagem?id=42').ok).toBe(true);
  });
});

describe('looksLikePageUrl', () => {
  it('detecta extensões de página', () => {
    expect(looksLikePageUrl('https://drive.google.com/file/d/abc/view')).toBe(false);
    expect(looksLikePageUrl('https://drive.google.com/drive/folders/abc')).toBe(false);
    expect(looksLikePageUrl('https://exemplo.com/foto.html')).toBe(true);
    expect(looksLikePageUrl('https://exemplo.com/pagina.php?id=1')).toBe(true);
    expect(looksLikePageUrl('https://exemplo.com/foto.png')).toBe(false);
  });

  it('não quebra com URL inválida', () => {
    expect(looksLikePageUrl('não-é-url')).toBe(false);
  });
});

describe('PHOTO_LINK_HINT', () => {
  it('orienta para link direto ou upload (página HTML não serve)', () => {
    expect(PHOTO_LINK_HINT).toMatch(/upload/);
    expect(PHOTO_LINK_HINT).toMatch(/Páginas HTML/);
  });
});
