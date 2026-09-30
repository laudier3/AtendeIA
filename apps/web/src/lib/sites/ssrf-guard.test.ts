// ─── Testes do guard SSRF — Fase 9 ─────────────────────────────────
// Funções puras (isBlockedIp, normalizeSiteUrl) sem mock; o restante
// roda contra um servidor http local real em 127.0.0.1 (allowlist via
// env, restaurada no fim) ou com resolvedor DNS injetado — nenhum
// pacote sai da máquina em teste algum.

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createValidatedLookup,
  isBlockedIp,
  normalizeSiteUrl,
  safeFetchSiteHtml,
  SiteFetchError,
  type HostResolver,
} from '@/lib/sites/ssrf-guard';

describe('isBlockedIp (falha fechada)', () => {
  it('bloqueia privados, loopback, link-local, CGNAT e reservados (v4)', () => {
    expect(isBlockedIp('10.1.2.3')).toBe(true);
    expect(isBlockedIp('172.16.0.1')).toBe(true);
    expect(isBlockedIp('172.31.255.255')).toBe(true);
    expect(isBlockedIp('192.168.0.1')).toBe(true);
    expect(isBlockedIp('127.0.0.1')).toBe(true);
    expect(isBlockedIp('169.254.1.1')).toBe(true);
    expect(isBlockedIp('100.64.0.1')).toBe(true);
    expect(isBlockedIp('0.0.0.0')).toBe(true);
    expect(isBlockedIp('224.0.0.1')).toBe(true);
    expect(isBlockedIp('198.18.0.1')).toBe(true);
  });

  it('libera IPs públicos (v4)', () => {
    expect(isBlockedIp('8.8.8.8')).toBe(false);
    expect(isBlockedIp('172.32.0.1')).toBe(false); // fora do 172.16/12
    expect(isBlockedIp('192.169.0.1')).toBe(false); // fora do 192.168/16
    expect(isBlockedIp('104.21.10.1')).toBe(false);
  });

  it('bloqueia v6 de loopback/ULA/link-local e o v4 mapeado', () => {
    expect(isBlockedIp('::1')).toBe(true);
    expect(isBlockedIp('::')).toBe(true);
    expect(isBlockedIp('fc00::1')).toBe(true);
    expect(isBlockedIp('fe80::1')).toBe(true);
    expect(isBlockedIp('::ffff:10.0.0.1')).toBe(true);
  });

  it('libera v6 público e v4 público mapeado', () => {
    expect(isBlockedIp('2606:4700::1111')).toBe(false);
    expect(isBlockedIp('::ffff:8.8.8.8')).toBe(false);
  });

  it('IP inválido é bloqueado (falha fechada)', () => {
    expect(isBlockedIp('não-é-ip')).toBe(true);
    expect(isBlockedIp('')).toBe(true);
  });
});

describe('normalizeSiteUrl', () => {
  const allowed = new Set(['fixture.local']);
  const none = new Set<string>();

  it('http fora da allowlist vira https', () => {
    const { url } = normalizeSiteUrl('http://loja.invalid/produto', none, false, true);
    expect(url.protocol).toBe('https:');
    expect(url.href).toBe('https://loja.invalid/produto');
  });

  it('http na allowlist é mantido (fixture local do e2e)', () => {
    const { url, allowlisted } = normalizeSiteUrl(
      'http://fixture.local:3100/x',
      allowed,
      false,
      true,
    );
    expect(url.protocol).toBe('http:');
    expect(allowlisted).toBe(true);
  });

  it('localhost só é permitido com a flag de e2e', () => {
    expect(normalizeSiteUrl('http://localhost:3100/', none, true, true).allowlisted).toBe(true);
    const semFlag = normalizeSiteUrl('http://localhost:3100/', none, false, true);
    expect(semFlag.allowlisted).toBe(false);
    expect(semFlag.url.protocol).toBe('https:'); // upgrade — nunca http fora da allowlist
  });

  it('rejeita credenciais, esquema não http(s) e URL sem host', () => {
    expect(() => normalizeSiteUrl('https://user:pass@loja.invalid/', none, false, true)).toThrow(
      SiteFetchError,
    );
    expect(() => normalizeSiteUrl('ftp://loja.invalid/', none, false, true)).toThrow(
      SiteFetchError,
    );
    expect(() => normalizeSiteUrl('não é uma url', none, false, true)).toThrow(SiteFetchError);
  });

  it('sem upgradeHttp, http fora da allowlist é NON_HTTPS (rebaixamento)', () => {
    expect(() => normalizeSiteUrl('http://loja.invalid/', none, false, false)).toThrow(
      /NON_HTTPS|Redirecionamento/i,
    );
  });
});

describe('safeFetchSiteHtml (servidor local)', () => {
  let server: Server;
  let base: string;
  const ORIGINAL_ALLOW = process.env.SITE_FETCH_ALLOWED_HOSTS;
  const ORIGINAL_E2E = process.env.E2E_FIXTURES;

  beforeEach(async () => {
    server = createServer((req, res) => {
      const path = req.url ?? '/';
      if (path === '/redirect') {
        res.writeHead(302, { Location: '/final' });
        res.end();
        return;
      }
      if (path === '/final') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<h1>final</h1>');
        return;
      }
      if (path === '/loop') {
        res.writeHead(302, { Location: '/loop' });
        res.end();
        return;
      }
      if (path === '/downgrade') {
        res.writeHead(302, { Location: 'http://loja.invalid/pagina' });
        res.end();
        return;
      }
      if (path === '/gzip') {
        const body = gzipSync(Buffer.from('<h1>comprimido</h1>'));
        res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' });
        res.end(body);
        return;
      }
      if (path === '/big') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('x'.repeat(64 * 1024));
        return;
      }
      if (path === '/slow') {
        return; // nunca responde — teste de timeout
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<h1>ok</h1>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.SITE_FETCH_ALLOWED_HOSTS = '127.0.0.1';
    process.env.E2E_FIXTURES = '1';
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.env.SITE_FETCH_ALLOWED_HOSTS = ORIGINAL_ALLOW;
    process.env.E2E_FIXTURES = ORIGINAL_E2E;
  });

  it('busca o HTML e segue redirect relativo (finalUrl atualizada)', async () => {
    const { finalUrl, html } = await safeFetchSiteHtml(`${base}/redirect`);
    expect(finalUrl).toBe(`${base}/final`);
    expect(html).toContain('<h1>final</h1>');
  });

  it('loop de redirect → TOO_MANY_REDIRECTS', async () => {
    await expect(safeFetchSiteHtml(`${base}/loop`)).rejects.toMatchObject({
      code: 'TOO_MANY_REDIRECTS',
    });
  });

  it('redirect que rebaixa para http fora da allowlist → NON_HTTPS', async () => {
    await expect(safeFetchSiteHtml(`${base}/downgrade`)).rejects.toMatchObject({
      code: 'NON_HTTPS',
    });
  });

  it('corpo acima do limite → TOO_LARGE', async () => {
    await expect(safeFetchSiteHtml(`${base}/big`, { maxBytes: 4096 })).rejects.toMatchObject({
      code: 'TOO_LARGE',
    });
  });

  it('descomprime gzip transparentemente', async () => {
    const { html } = await safeFetchSiteHtml(`${base}/gzip`);
    expect(html).toContain('<h1>comprimido</h1>');
  });

  it('loopback é BLOQUEADO sem a allowlist (falha fechada)', async () => {
    process.env.SITE_FETCH_ALLOWED_HOSTS = '';
    process.env.E2E_FIXTURES = '0';
    await expect(safeFetchSiteHtml(`${base}/`)).rejects.toMatchObject({ code: 'BLOCKED_HOST' });
  });

  it('servidor que não responde → TIMEOUT', async () => {
    await expect(safeFetchSiteHtml(`${base}/slow`, { timeoutMs: 200 })).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
  });

  it('resolvedor injetado com IP privado → BLOCKED_HOST (sem rede)', async () => {
    const resolver: HostResolver = async () => [{ address: '10.0.0.9' }];
    await expect(safeFetchSiteHtml('https://loja.invalid/', { resolver })).rejects.toMatchObject({
      code: 'BLOCKED_HOST',
    });
  });

  it('resolvedor injetado que falha → DNS_FAILED', async () => {
    const resolver: HostResolver = async () => {
      throw new Error('ENOTFOUND');
    };
    await expect(safeFetchSiteHtml('https://loja.invalid/', { resolver })).rejects.toMatchObject({
      code: 'DNS_FAILED',
    });
  });
});

describe('createValidatedLookup (contrato do callback do node)', () => {
  // Regressão real: com autoSelectFamily (padrão do node ≥20) o lookup é
  // chamado com `options.all: true` e espera (err, [{address, family}]) —
  // devolver (err, string, family) quebrava a conexão de QUALQUER site
  // com ERR_INVALID_IP_ADDRESS (o string era iterado como array).

  const PUBLIC_V4 = '93.184.215.14';
  const PUBLIC_V6 = '2606:2800:220:1:248:1893:25c8:1946';

  function callLookup(
    resolver: HostResolver,
    options: unknown,
  ): Promise<[Error | null, unknown, unknown]> {
    const lookup = createValidatedLookup(resolver);
    return new Promise((resolve) => {
      (
        lookup as unknown as (
          host: string,
          opts: unknown,
          cb: (err: Error | null, a?: unknown, f?: unknown) => void,
        ) => void
      )('loja.invalid', options, (err, a, f) => resolve([err, a, f]));
    });
  }

  it('com all:true devolve o array {address, family} (v4 e v6)', async () => {
    const resolver: HostResolver = async () => [{ address: PUBLIC_V4 }, { address: PUBLIC_V6 }];
    const [err, value] = await callLookup(resolver, { hints: 32, all: true });
    expect(err).toBeNull();
    expect(value).toEqual([
      { address: PUBLIC_V4, family: 4 },
      { address: PUBLIC_V6, family: 6 },
    ]);
  });

  it('sem all devolve (address, family) do primeiro IP seguro', async () => {
    const resolver: HostResolver = async () => [{ address: PUBLIC_V6 }];
    const [err, address, family] = await callLookup(resolver, { hints: 32 });
    expect(err).toBeNull();
    expect(address).toBe(PUBLIC_V6);
    expect(family).toBe(6);
  });

  it('callback na posição de options (forma clássica de 2 argumentos)', async () => {
    const resolver: HostResolver = async () => [{ address: PUBLIC_V4 }];
    const [err, address, family] = await callLookup(resolver, undefined);
    expect(err).toBeNull();
    expect(address).toBe(PUBLIC_V4);
    expect(family).toBe(4);
  });

  it('qualquer IP bloqueado na resposta mista → BLOCKED_HOST (all:true)', async () => {
    const resolver: HostResolver = async () => [{ address: PUBLIC_V4 }, { address: '10.0.0.9' }];
    const [err] = await callLookup(resolver, { all: true });
    expect(err).toBeInstanceOf(SiteFetchError);
    expect((err as SiteFetchError).code).toBe('BLOCKED_HOST');
  });

  it('resolução vazia → BLOCKED_HOST (falha fechada)', async () => {
    const resolver: HostResolver = async () => [];
    const [err] = await callLookup(resolver, { all: true });
    expect(err).toBeInstanceOf(SiteFetchError);
    expect((err as SiteFetchError).code).toBe('BLOCKED_HOST');
  });

  it('falha de DNS → DNS_FAILED também no contrato all:true', async () => {
    const resolver: HostResolver = async () => {
      throw new Error('ENOTFOUND');
    };
    const [err] = await callLookup(resolver, { all: true });
    expect(err).toBeInstanceOf(SiteFetchError);
    expect((err as SiteFetchError).code).toBe('DNS_FAILED');
  });
});
