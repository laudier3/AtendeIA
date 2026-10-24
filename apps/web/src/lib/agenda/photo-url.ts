// ─── Validação de URL de foto do profissional (link) ───────────────
// Módulo PURO (sem imports de node/server): roda no client (prévia) e no
// server (actions) com as MESMAS regras. Política de URL:
//   - só https (o site é servido em https — http viraria mixed content e
//     o CSP de produção nem autoriza o scheme http);
//   - http é aceito SÓ para localhost/127.0.0.1 (dev local e fixtures do
//     e2e) — nunca em produção;
//   - sem credenciais embutidas (usuário/senha na URL);
//   - sem javascript:/data: (só http/https sobrevivem ao parse).
// NUNCA faz fetch: quem prova que a imagem realmente carrega é o
// NAVEGADOR (a prévia <img> com onLoad/onError), não o servidor — evita
// requisição automática a URL arbitrária (SSRF).

export const PHOTO_URL_MAX_LENGTH = 500;

export type PhotoUrlResult = { ok: true; url: string } | { ok: false; error: string };

const DEV_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Hosts de testes locais podem usar http (dev/e2e) — produção não. */
export function isDevHttpHost(hostname: string): boolean {
  return DEV_HTTP_HOSTS.has(hostname);
}

export function validatePhotoUrl(raw: string): PhotoUrlResult {
  const value = raw.trim();
  if (value === '') return { ok: false, error: 'Informe o link da imagem.' };
  if (value.length > PHOTO_URL_MAX_LENGTH) {
    return { ok: false, error: 'Link muito longo (máx. 500 caracteres).' };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return {
      ok: false,
      error: 'Link inválido. Use o endereço completo, começando com https://.',
    };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'O link precisa começar com https://.' };
  }
  if (parsed.protocol === 'http:' && !isDevHttpHost(parsed.hostname)) {
    return {
      ok: false,
      error: 'Use um link com https://. Endereços http só funcionam para testes locais.',
    };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: 'Links com usuário/senha embutidos não são aceitos.' };
  }
  return { ok: true, url: parsed.href };
}

/** Heurística honesta: extensões típicas de PÁGINA (não de imagem).
 * O teste definitivo continua sendo a prévia carregar no navegador. */
export function looksLikePageUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return /\.(html?|php|aspx?|jsp)([?#].*)?$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

export const PHOTO_LINK_HINT =
  'Use um link direto da imagem (ex.: terminando em .jpg, .png ou .webp). ' +
  'Páginas HTML (como galerias do Google Drive) não funcionam como foto — ' +
  'nesse caso, use a opção de upload.';
