import { describe, expect, test } from 'vitest';
import { SECURITY_HEADERS, applySecurityHeaders, getAuthRedirect } from './proxy';

/**
 * Testes de segurança do proxy: garantem que TODA resposta passa com o
 * conjunto completo de headers defensivos. Se um header for removido ou
 * afrouxado, esta suíte quebra.
 */
describe('headers de segurança do proxy', () => {
  test('cobre o conjunto obrigatório de headers defensivos', () => {
    expect(SECURITY_HEADERS['X-Content-Type-Options']).toBe('nosniff');
    expect(SECURITY_HEADERS['X-Frame-Options']).toBe('DENY');
    expect(SECURITY_HEADERS['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(SECURITY_HEADERS['Strict-Transport-Security']).toBe('max-age=31536000');
    expect(SECURITY_HEADERS['X-DNS-Prefetch-Control']).toBe('off');
    expect(SECURITY_HEADERS['Permissions-Policy']).toContain('camera=()');
    expect(SECURITY_HEADERS['Permissions-Policy']).toContain('geolocation=()');
  });

  test('CSP restringe a origens próprias e bloqueia iframe/objetos/form externos', () => {
    const csp = SECURITY_HEADERS['Content-Security-Policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("base-uri 'self'");
  });

  test('CSP permite o checkout embutido da Stripe (script e iframe)', () => {
    // Regressão real: sem js.stripe.com no script-src/frame-src o botão
    // de assinar abria o dialog mas o formulário de cartão nunca
    // carregava (CSP bloqueava o script do loadStripe E o iframe).
    const csp = SECURITY_HEADERS['Content-Security-Policy'];
    expect(csp).toContain('https://js.stripe.com');
    expect(csp).toMatch(/script-src[^;]*https:\/\/js\.stripe\.com/);
    expect(csp).toMatch(/frame-src[^;]*https:\/\/js\.stripe\.com/);
  });

  test('CSP permite o vídeo de integração do WhatsApp (iframe do YouTube)', () => {
    // Regressão real: sem youtube-nocookie.com no frame-src o vídeo
    // embutido na aba Integrações nunca carrega (iframe bloqueado).
    const csp = SECURITY_HEADERS['Content-Security-Policy'];
    expect(csp).toMatch(/frame-src[^;]*https:\/\/www\.youtube-nocookie\.com/);
  });

  test('CSP permite fotos de profissionais por LINK (https em img-src)', () => {
    // Regressão real (out/2026): img-src era 'self' data: e o navegador
    // bloqueava QUALQUER imagem externa — a foto por link do profissional
    // nunca carregava, mesmo com <img>, banco e action corretos. https:
    // como scheme-source só vale para img-src (imagem não executa código);
    // http:// segue bloqueado (sem `http:` na diretiva).
    const csp = SECURITY_HEADERS['Content-Security-Policy'];
    expect(csp).toMatch(/img-src[^;]*https:/);
    expect(csp).not.toMatch(/img-src[^;]*http:/);
    expect(csp).toContain("img-src 'self' data: https:");
  });

  test('applySecurityHeaders aplica todos os headers numa resposta vazia', () => {
    const response = applySecurityHeaders(new Response('ok'));
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(response.headers.get(name)).toBe(value);
    }
  });
});

/**
 * Redirect otimista de auth: o proxy só olha a PRESENÇA do cookie.
 * A validação real da sessão fica no servidor (getCurrentUser) — estes
 * testes garantem que o proxy nunca decide autorização além disso.
 */
describe('redirect otimista de autenticação (proxy)', () => {
  test('painel sem cookie redireciona para /entrar', () => {
    expect(getAuthRedirect('/painel', false)).toBe('/entrar');
    expect(getAuthRedirect('/painel/', false)).toBe('/entrar');
  });

  test('painel com cookie (mesmo inválido) NÃO é barrado pelo proxy', () => {
    // Barreira só de conveniência — a checagem segura é do servidor.
    expect(getAuthRedirect('/painel', true)).toBeNull();
  });

  test('entrar/registrar nunca são redirecionados pelo proxy (evita loop)', () => {
    // A checagem de "já logado" dessas páginas é do SERVIDOR
    // (getCurrentUser → /painel) — redirect duplo criaria loop
    // infinito com cookie inválido.
    for (const path of ['/entrar', '/registrar']) {
      expect(getAuthRedirect(path, false)).toBeNull();
      expect(getAuthRedirect(path, true)).toBeNull();
    }
  });

  test('rotas públicas nunca são redirecionadas', () => {
    for (const path of ['/', '/termos', '/privacidade', '/api/health', '/api/ready']) {
      expect(getAuthRedirect(path, false)).toBeNull();
      expect(getAuthRedirect(path, true)).toBeNull();
    }
  });
});
