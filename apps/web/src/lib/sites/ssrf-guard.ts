// ─── Guard SSRF para análise de sites — Fase 9 ─────────────────────
// A biblioteca de sites deixa o usuário cadastrar a URL de um site e o
// SERVIDOR baixa a página (nunca o navegador). Este módulo é a única
// porta de rede para isso e bloqueia SSRF em camadas:
//   1. https obrigatório fora da allowlist — http digitado vira https;
//      redirect que "rebaixe" para http é recusado (NON_HTTPS);
//   2. DNS resolvido com `all: true` — QUALQUER IP privado/loopback/
//      link-local entre as respostas bloqueia (anti DNS-rebinding com
//      resposta mista);
//   3. o IP validado é o IP usado na conexão (lookup custom do node) —
//      trocar o DNS depois da validação não muda o destino;
//   4. redirects manuais revalidados (máx. 5), timeout 10s, corpo até
//      5MB (comprimido E descomprimido).
// A allowlist vem de SITE_FETCH_ALLOWED_HOSTS (CSV; usada no e2e com
// 127.0.0.1) e localhost só é permitido com E2E_FIXTURES=1. Este módulo
// nunca roda no worker (só nas rotas do painel).

import { lookup as dnsLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';

export type SiteFetchErrorCode =
  | 'INVALID_URL'
  | 'NON_HTTPS'
  | 'BLOCKED_HOST'
  | 'DNS_FAILED'
  | 'TOO_MANY_REDIRECTS'
  | 'TIMEOUT'
  | 'TOO_LARGE'
  | 'FETCH_FAILED';

/** Falha da busca — `code` é estável para o caller traduzir; a mensagem
 * nunca carrega o corpo da resposta nem dados sensíveis. */
export class SiteFetchError extends Error {
  readonly code: SiteFetchErrorCode;

  constructor(code: SiteFetchErrorCode, message: string) {
    super(message);
    this.name = 'SiteFetchError';
    this.code = code;
  }
}

// ─── Lista de bloqueio de IPs ───────────────────────────────────────
// net.BlockList (node ≥15) com todos os ranges não roteáveis na internet
// pública: privados, loopback, link-local, CGNAT, multicast e reservados
// (v4 e v6). Falha fechada: IP não parseável é tratado como bloqueado.
const BLOCKLIST = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKLIST.addSubnet(net, prefix, net.includes(':') ? 'ipv6' : 'ipv4');
}

/** true = o IP NÃO pode ser destino da busca (privado/loopback/etc.). */
export function isBlockedIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 0) return true; // falha fechada
  if (family === 6 && ip.toLowerCase().startsWith('::ffff:')) {
    return isBlockedIp(ip.slice(7)); // IPv4 mapeado — avalia o v4 embutido
  }
  return BLOCKLIST.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

// ─── Política de allowlist (env lido na hora, padrão AUTH_SECRET) ───

export type SiteFetchPolicy = {
  allowedHosts: ReadonlySet<string>;
  localhostAllowed: boolean;
};

export function readSiteFetchPolicy(): SiteFetchPolicy {
  const raw = process.env.SITE_FETCH_ALLOWED_HOSTS ?? '';
  const allowedHosts = new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  return { allowedHosts, localhostAllowed: process.env.E2E_FIXTURES === '1' };
}

function isHostAllowed(
  hostname: string,
  host: string,
  allowed: ReadonlySet<string>,
  localhostAllowed: boolean,
): boolean {
  if (localhostAllowed && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname)) {
    return true;
  }
  const lowerHostname = hostname.toLowerCase();
  const lowerHost = host.toLowerCase();
  return allowed.has(lowerHostname) || allowed.has(lowerHost);
}

// ─── Normalização da URL ────────────────────────────────────────────

export type NormalizedSiteUrl = { url: URL; allowlisted: boolean };

/**
 * Valida a URL e decide o esquema. Com `upgradeHttp`, http fora da
 * allowlist vira https (o usuário digitou o link do site — perdoa e
 * protege); sem `upgradeHttp` (redirects), http fora da allowlist é
 * recusado com NON_HTTPS — nunca seguimos um rebaixamento https→http.
 * Host allowlisted pode ser http (fixture do e2e roda em http local).
 */
export function normalizeSiteUrl(
  raw: string,
  allowedHosts: ReadonlySet<string>,
  localhostAllowed: boolean,
  upgradeHttp: boolean,
): NormalizedSiteUrl {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SiteFetchError('INVALID_URL', 'URL inválida.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new SiteFetchError('INVALID_URL', 'URL com credenciais não é aceita.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SiteFetchError('INVALID_URL', 'Somente URLs http(s) são aceitas.');
  }
  if (url.hostname === '') {
    throw new SiteFetchError('INVALID_URL', 'URL sem host.');
  }
  // IP literal: o node NÃO chama o lookup custom para IPs (conecta
  // direto) — a checagem precisa acontecer aqui. Brackets do v6 saem
  // porque isIP não os aceita.
  const rawHostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  const allowlisted = isHostAllowed(url.hostname, url.host, allowedHosts, localhostAllowed);
  if (!allowlisted && isIP(rawHostname) > 0 && isBlockedIp(rawHostname)) {
    throw new SiteFetchError('BLOCKED_HOST', 'O destino aponta para um IP não permitido.');
  }
  if (!allowlisted && url.protocol === 'http:') {
    if (!upgradeHttp) {
      throw new SiteFetchError('NON_HTTPS', 'Redirecionamento para http não é permitido.');
    }
    url.protocol = 'https:';
    if (url.port === '80') url.port = '';
  }
  return { url, allowlisted };
}

// ─── Resolução de DNS validada ──────────────────────────────────────

export type HostResolver = (hostname: string) => Promise<Array<{ address: string }>>;

const defaultResolver: HostResolver = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true }, (err, addresses) => {
      if (err) reject(err);
      else resolve(addresses.map((a) => ({ address: a.address })));
    });
  });

/**
 * Lookup custom do node: valida TODAS as respostas do DNS e devolve o
 * primeiro IP seguro como destino da conexão. A conexão passa a usar
 * esse IP exato — o DNS pode mudar depois da validação que o destino
 * não muda (rebinding neutralizado). Erros viram SiteFetchError com
 * código estável (DNS_FAILED / BLOCKED_HOST).
 *
 * O node tem DOIS contratos de callback para lookup:
 * - sem `all` (lookupAndConnect clássico): (err, address, family);
 * - com `options.all: true` (autoSelectFamily/Happy Eyeballs — o padrão
 *   desde o node 20): (err, [{address, family}, ...]) — devolver string
 *   no lugar do array quebra a conexão com ERR_INVALID_IP_ADDRESS.
 * A família vem de `isIP` do próprio endereço (a resposta do DNS pode
 * misturar v4/v6 e o node usa a família para escolher o socket).
 */
export function createValidatedLookup(resolver: HostResolver): LookupFunction {
  return ((hostname: string, options: unknown, callback: unknown): void => {
    const opts = typeof options === 'function' ? null : (options as { all?: boolean } | null);
    const cb =
      typeof options === 'function'
        ? (options as (err: Error | null, a: unknown, f?: unknown) => void)
        : (callback as (err: Error | null, a: unknown, f?: unknown) => void);
    resolver(hostname).then(
      (addresses) => {
        const blocked = addresses.find((a) => isBlockedIp(a.address));
        if (addresses.length === 0 || blocked) {
          cb(
            new SiteFetchError('BLOCKED_HOST', 'O destino aponta para um IP não permitido.'),
            '',
            0,
          );
          return;
        }
        if (opts?.all) {
          cb(
            null,
            addresses.map((a) => ({ address: a.address, family: isIP(a.address) })),
          );
          return;
        }
        const first = addresses[0]!;
        cb(null, first.address, isIP(first.address));
      },
      () => {
        cb(new SiteFetchError('DNS_FAILED', 'Não foi possível resolver o domínio do site.'), '', 0);
      },
    );
  }) as unknown as LookupFunction;
}

// ─── Busca ───────────────────────────────────────────────────────────

export type SafeFetchSiteOptions = {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Só em testes: resolvedor DNS alternativo. */
  resolver?: HostResolver;
};

export type SiteFetchResult = { finalUrl: string; html: string };

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;

/** Cabeçalhos de um navegador comum — sites reais bloqueiam UA vazio. */
const FETCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; SmartAtendeSiteBot/1.0)',
  Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
  'Accept-Encoding': 'gzip, deflate, br',
  'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5',
};

function decodeBody(body: Buffer, contentEncoding: unknown): Buffer {
  const raw = Array.isArray(contentEncoding) ? contentEncoding[0] : contentEncoding;
  const encoding = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (encoding === 'gzip' || encoding === 'x-gzip') return gunzipSync(body);
  if (encoding === 'deflate') return inflateSync(body);
  if (encoding === 'br') return brotliDecompressSync(body);
  return body;
}

type FetchedResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
};

function fetchOnce(
  current: NormalizedSiteUrl,
  opts: { timeoutMs: number; maxBytes: number; resolver?: HostResolver },
): Promise<FetchedResponse> {
  const { url, allowlisted } = current;
  const transport = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const lookup = allowlisted ? undefined : createValidatedLookup(opts.resolver ?? defaultResolver);

  // timer fora do executor: o finally precisa enxergá-lo em qualquer
  // caminho de settle (resolve, reject ou destroy do stream).
  let timer: NodeJS.Timeout | undefined;

  return new Promise<FetchedResponse>((resolve, reject) => {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), opts.timeoutMs);

    const req = transport(
      url,
      {
        method: 'GET',
        signal: controller.signal,
        headers: FETCH_HEADERS,
        lookup,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > opts.maxBytes) {
            req.destroy(new SiteFetchError('TOO_LARGE', 'Resposta do site maior que o limite.'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          let body: Buffer;
          try {
            body = decodeBody(Buffer.concat(chunks), res.headers['content-encoding']);
          } catch {
            reject(
              new SiteFetchError(
                'FETCH_FAILED',
                'Não foi possível decodificar a resposta do site.',
              ),
            );
            return;
          }
          if (body.length > opts.maxBytes) {
            reject(new SiteFetchError('TOO_LARGE', 'Resposta do site maior que o limite.'));
            return;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
        res.on('error', () => {
          reject(new SiteFetchError('FETCH_FAILED', 'Falha ao ler a resposta do site.'));
        });
      },
    );

    req.on('error', (err: NodeJS.ErrnoException) => {
      if (err instanceof SiteFetchError) {
        reject(err);
      } else if (err.name === 'AbortError' || controller.signal.aborted) {
        reject(new SiteFetchError('TIMEOUT', 'Tempo limite ao buscar o site.'));
      } else {
        // O código cru (ECONNREFUSED, ERR_INVALID_IP_ADDRESS…) fica SÓ
        // na mensagem interna — o client nunca a vê (a rota traduz por
        // code) e o log de produção ganha diagnóstico.
        reject(
          new SiteFetchError(
            'FETCH_FAILED',
            `Falha de rede ao buscar o site (${err.code ?? err.name}).`,
          ),
        );
      }
    });
    req.end();
  }).finally(() => clearTimeout(timer));
}

/**
 * Baixa o HTML de um site com o guard completo. Devolve a URL final
 * (após redirects) e o HTML decodificado. Lança SiteFetchError.
 */
export async function safeFetchSiteHtml(
  rawUrl: string,
  opts: SafeFetchSiteOptions = {},
): Promise<SiteFetchResult> {
  const policy = readSiteFetchPolicy();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;

  // URL inicial: http vira https (perdão + proteção). Redirects: cada
  // salto é revalidado do zero (allowlist, DNS, IP).
  let current = normalizeSiteUrl(rawUrl, policy.allowedHosts, policy.localhostAllowed, true);
  for (let hop = 0; ; hop++) {
    const { status, headers, body } = await fetchOnce(current, {
      timeoutMs,
      maxBytes,
      // exactOptionalPropertyTypes: não passar undefined explícito.
      ...(opts.resolver ? { resolver: opts.resolver } : {}),
    });

    if (status >= 300 && status < 400) {
      if (hop >= maxRedirects) {
        throw new SiteFetchError(
          'TOO_MANY_REDIRECTS',
          `Mais de ${maxRedirects} redirecionamentos.`,
        );
      }
      const rawLocation = headers.location;
      const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
      if (!location) {
        throw new SiteFetchError('FETCH_FAILED', `Redirecionamento (HTTP ${status}) sem Location.`);
      }
      const nextRaw = new URL(location, current.url).href;
      current = normalizeSiteUrl(nextRaw, policy.allowedHosts, policy.localhostAllowed, false);
      continue;
    }

    if (status < 200 || status >= 300) {
      throw new SiteFetchError('FETCH_FAILED', `Resposta inesperada do site (HTTP ${status}).`);
    }
    return { finalUrl: current.url.href, html: body.toString('utf8') };
  }
}
