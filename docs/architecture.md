# Arquitetura — AtendeIA

## Contexto

SaaS multi-tenant de atendimento por IA no WhatsApp para clínicas, consultórios e negócios de agenda (Brasil, LGPD). A spec (siga.txt) exige 12 fases, segurança como prioridade máxima e proíbe código superficial (§40: nada de TODOs vazios, funções falsas, mocks de API em produção).

**Forma escolhida: monólito modular em monorepo** — extração para serviços separados só quando houver pressão real. Domínios futuros nascem como `packages/*` na sua fase, com código real.

## Log de decisões (o porquê de cada escolha)

| Decisão | Motivo |
| --- | --- |
| npm workspaces + Turborepo | Spec exige `npm run lint/typecheck/test` no repositório inteiro; cache de tasks para 10+ packages |
| TypeScript **6.0.3** (não 7) | TS 7 é o compilador Go-native; quebra typescript-eslint 8. Pin explícito |
| Next.js **16.3.4** + Turbopack | `proxy.ts` (não `middleware.ts`), `next lint` removido (ESLint 9 flat direto), APIs async de request |
| Prisma **7.10.0** + `@prisma/adapter-pg` | Prisma 7 proíbe `datasource.url` no schema e exige driver adapter; `prisma.config.ts` com `env()`; CLI não auto-carrega `.env` → `loadEnvFile` com walk-up no `@atendeia/config` |
| Client Prisma **singleton lazy** (Proxy) | `next build` importa módulos de rota na coleta de configuração; instanciar o client no import exigiria banco no build. O client só nasce no primeiro uso; env é validada no boot (instrumentation) |
| BullMQ **5.81.0 pinado** (não v6) | v6 muda `repeat` para Job Schedulers. `maxRetriesPerRequest: null` obrigatório na connection; handler `failed` sempre anexado. Worker compila com esbuild (bullmq/ioredis embutidos; pg/@prisma externalizados — o trace standalone do Next só cobre o server.js) |
| Prova real do worker: job recorrente `health-ping` | Escreve `worker:last-ping` no Redis a cada 15s; healthcheck do compose e teste de integração verificam a chave (prova ponta-a-ponta, não mock) |
| Vitest **4** com 3 projects: `unit`, `integration`, `security` | Integration exige Postgres/Redis reais (globalSetup falha com mensagem clara se o compose estiver fora). `exclude` explícito — sem ele, testes de deps transitivas (ex.: @electric-sql do Prisma) entram na suíte |
| Teste de isolamento de tenant obrigatório | Roda na suíte integration E na security: usuário do Tenant A nunca aparece em queries do Tenant B; cascade não apaga usuários |
| ESLint flat **dividido**: raiz TS-only, `apps/web` estende com Next | O plugin do Next reclama de "Pages directory" em packages TS puro mesmo com rules file-scoped. `eslint-config-prettier/flat` por último |
| Husky + lint-staged — hook **dormente** | O git desta máquina tem raiz em `/home/hk` (a casa inteira é um repo); o hook foi criado mas não dispara aqui. Nunca mexer em `/home/hk/.git` |
| Porta **3100** para o web | A 3000 é de outro app do PM2 desta máquina. Host: postgres **5435**, redis **6382** (5432-5434 e 6379-6381 ocupados por outros containers) |
| Compose com `name: atendeia` explícito | Sem nome, o projeto herda o nome do diretório ("docker") e colide com o projeto nutriguard desta máquina — containers seriam recriados por cima. **Nunca remover o `name`** |
| postgres:18-alpine com volume em `/var/lib/postgresql` | PG18 moveu o PGDATA; montar em `/var/lib/postgresql/data` (path antigo) quebraria a persistência |
| Docker multi-stage, non-root (`nextjs`) | deps → migrator (migrate deploy + seed, one-shot) → build → runner. Standalone com `outputFileTracingRoot` na raiz do repo (senão o trace perde deps hoisted do monorepo) + `serverExternalPackages` p/ pg/ioredis/prisma |
| `HOSTNAME: 0.0.0.0` no serviço web | O `server.js` do standalone liga em `process.env.HOSTNAME`; o Docker define `HOSTNAME` como o ID do container (resolvível só na rede interna) e o Next passa a não escutar no loopback — healthcheck e nginx quebram |
| Healthchecks com `127.0.0.1` (nunca `localhost`) | O server liga só em IPv4; o busybox wget tenta `::1` primeiro e falha sem fallback — "Connection refused" com o serviço de pé |
| Worker bundle em **CJS** (`--format=cjs`) | ESM + `--platform=node` quebra `require` dinâmico de pacotes CJS embutidos (dotenv: `require('fs')`) — CJS roda sem top-level await e sem esse risco |
| Portas host parametrizáveis (`POSTGRES_HOST_PORT`, `REDIS_HOST_PORT`) | Defaults 5435/6382; permite subir a stack com portas alternativas sem editar o compose (usado na validação do gate) |
| Nginx na frente (porta 80) | gzip, `limit_req_zone` de 10r/s na API, `client_max_body_size 10m`, headers de proxy, TLS/Let's Encrypt preparados (comentados) para a Fase 12 |
| Segurança Fase 1: `SECURITY_HEADERS` extraídos no proxy | `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, CSP estrita. `'unsafe-inline'` no script-src por causa dos scripts inline do RSC — nonces entram na Fase 11. Extraídos como função pura para o teste de segurança ser real |
| Auth custom na Fase 2 (não Auth.js) | Decisão do usuário: sessões em banco + cookie httpOnly + Argon2id, revogação imediata |
| Playwright contra `next start` (não dev) | Testa o artefato real; `webServer` com `reuseExistingServer: !CI`. E2E cobre landing com planos do banco + health/ready + headers de segurança |
| Assinatura única por tenant: `Subscription.tenantId @unique`, toda escrita via `upsert` | Prisma não tem partial unique index; o `@unique` resolve estruturalmente "uma assinatura por tenant". Status vem do webhook da Stripe (spec §13), nunca de totais no frontend |
| "Plano assinado" = `ACTIVE` \| `PAST_DUE` | PAST_DUE é dunning — cortar acesso antes de cancelar de fato seria pior. Os gates (WhatsApp, IA) consultam essa regra no servidor, nunca confiam no frontend |
| Demo com `Subscription` ACTIVE sem IDs da Stripe | O seed inteiro é fictício; inventar `stripeSubscriptionId` apontaria para objetos inexistentes na Stripe. O gate consulta só o status |
| AccessToken do WhatsApp em AES-256-GCM (chave derivada de `AUTH_SECRET` via sha256), verifyToken só como SHA-256 | Token nunca em plaintext (spec §31) e nunca retorna ao frontend; verificação da Meta por hash — o original não é recuperável nem precisa ser |
| `WebhookEvent` sem payload + `@@unique([source, externalId])` | LGPD: minimização — nunca persistir conteúdo de webhook. Idempotência de reenvios (Stripe/Meta) por uniqueness; evento gravado só depois de processar |
| Webhook do WhatsApp por conexão (`/api/webhooks/whatsapp/[connectionId]`); GET hub.challenge marca verificado | É a mesma URL que a Meta usa para verificar a conexão; POST valida `X-Hub-Signature-256` timing-safe sobre o corpo bruto. O processamento das mensagens fica na Fase 4 (dito honestamente na UI) |
| Checkout da Stripe via Server Action com `redirect()` fora de try/catch; Product+Price criados no 1º checkout de cada plano | Idiomático Next 16; criação idempotente (`updateMany` com `stripePriceId: null`) e persistida — nenhuma chamada de API durante build/render |
| Modal de planos: decisão no servidor + cookie httpOnly `atendeia_plan_modal_dismissed` | Requisito do usuário: lembrar de assinar a cada login. O dismiss morre no logout (cookie limpo na action) — o modal sempre reaparece no próximo login de tenant sem assinatura |
| Chat IA sem streaming, POST `/api/painel/ai/chat`, provider OpenAI-compatible por plain fetch | Mesma técnica do projeto de referência: AbortController+timeout, erros mapeados, fallback rule-based honesto com flag `degraded` quando o LLM falha — nunca resposta fake (§40). Rate limit próprio `ai-chat:{userId}` (§30) |

## Fluxo de uma requisição

```
nginx :80 → web :3000 (Next standalone, não-root)
  ├─ instrumentation (boot): loadEnvFile + parseEnv — falha clara se env faltar
  ├─ proxy.ts: headers de segurança em toda resposta (só _next/static e favicon fora)
  ├─ / (landing): Server Component force-dynamic, planos via Prisma (banco real)
  ├─ /painel: visão geral + seção Planos (status REAL da assinatura); modal de planos por tenant sem assinatura; /painel/ia e integração WhatsApp gated no servidor
  ├─ /api/stripe/webhook: POST com corpo bruto, assinatura HMAC verificada, eventos idempotentes → Subscription/Tenant
  ├─ /api/webhooks/whatsapp/[connectionId]: GET hub.challenge (verificação da Meta) + POST com X-Hub-Signature-256 timing-safe
  ├─ /api/painel/ai/chat: POST/GET gated por assinatura + rate limit; persiste conversa e responde sem streaming (fallback honesto se o LLM falhar)
  ├─ /api/health: liveness (sem dependências)
  └─ /api/ready: SELECT 1 no Postgres + PING no Redis → 200/503
worker (BullMQ): job recorrente health-ping → Redis `worker:last-ping`
```

## Estratégia de testes

- **Unit**: regras puras — validações Zod, headers de segurança, parseEnv fail-fast.
- **Integration** (Postgres/Redis reais): isolamento de tenant, cascade, pipeline BullMQ.
- **Security**: headers defensivos + isolamento cross-tenant (o teste roda também aqui, como gate dedicado).
- **E2E** (Playwright, chromium): landing pt-BR com dados do seed, health, ready, headers de segurança; auth/dashboard com dados REAIS do banco; plans (modal a cada login, gate WhatsApp/IA, criação de conexão + verificação real do webhook, chat com resposta do provider ou fallback honesto — nunca navega a checkout.stripe.com, checkout testado em vitest com SDK mockado).
- **CI** (GitHub Actions): lint → typecheck → unit → integração → segurança → build → E2E, com Postgres/Redis do compose, migrations e seed antes da integração.

## Escopo diferido (fases seguintes)

F3 clientes/serviços/profissionais/agenda · F4 processamento das mensagens do WhatsApp Cloud API (conexão + verificação do webhook já feitas) · F5 tools auditadas da IA (chat gated por assinatura já existe) · F6 inbox/handoff · F7 portal do cliente (cancelamento, troca de plano — checkout e webhook da Stripe já feitos) · F8 Resend · F9 campanhas · F10 analytics · F11 hardening (nonces CSP, auditoria, LGPD completa) · F12 produção (TLS, orquestração, observabilidade).
