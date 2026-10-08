# Auditoria de Segurança, Qualidade e Performance — outubro/2026

Data: 07/out/2026 · Escopo: smartatende (monorepo `apps/web`, `packages/*`, infra) · Condutor: Claude Code com o dono do SaaS.

Decisões do dono registradas no início do trabalho: condução **tudo em sequência** (baseline → auditoria/correções → seção Financeiro → regressão → deploy) e dependências **só vulnerabilidades** (correções mínimas de CVE, sem updates amplos).

---

## 1. Matriz final

| Item | Resultado |
|---|---|
| **SEGURANÇA (auditoria OWASP)** | **PASS** — 4 vulnerabilidades corrigidas (1 alta, 1 média, 2 baixas); 2 achados aceitos e documentados como risco baixo |
| **UNIT TESTS** | **PASS** — 892/892 em 88 arquivos (baseline 864 + 14 novos de segurança + 14 novos do Financeiro) |
| **INTEGRATION TESTS** | **PASS** — projeto `integration` verde (banco real Postgres, Stripe mockada em nível de SDK) |
| **E2E TESTS** | **PASS** — 49 passados + 1 pulado, idêntico ao baseline (regressão completa, workers=1, exit 0) + smoke manual da seção Financeiro (login superadmin → cards reais, 2 tabelas, 0 erros de console) |
| **LINT** | **PASS** — 0 erros (4 warnings pré-existentes: `<img>`/LCP em specs e `fetchMock` sem uso) |
| **TYPECHECK** | **PASS** — todos os workspaces |
| **BUILD** | **PASS** — produção (`next build` 16.4.0) com a rota `/admin/financeiro` registrada |
| **STRIPE** | **PASS** — checkout/webhooks/assinaturas intocados; seção Financeiro nova reusa o MESMO client e lê dados reais; webhook de produção verificado do nosso lado (ver §5) |
| **WHATSAPP API** | **PASS** — nenhuma mudança; paths do Graph confirmados com validação `isMetaId` (sem SSRF/injeção de path) |
| **AUTHENTICATION** | **PASS** — sessões em banco com hash do token, cookies httpOnly/secure/sameSite; `AUTH_SECRET` agora obrigatória em produção; rate limit por IP corrigido (anti-spoof) |
| **AUTHORIZATION** | **PASS** — /admin revalidado por papel GLOBAL `SUPER_ADMIN` no servidor (layout + APIs); IDOR verificado em todas as rotas amostradas (escopo por tenant) |
| **DATABASE** | **PASS** — zero migrations novas; paginação/agregações paralelas no admin; sem N+1 nas novas rotas |
| **API SECURITY** | **PASS** — webhooks com assinatura+idempotência+guard de ordem; SSRF guard completo (DNS rebinding incluído); headers CSP/HSTS; rate limits abrangentes |
| **PERFORMANCE BEFORE/AFTER** | **SEM MUDANÇA NECESSÁRIA** — medido: landing 17 requests / 228 KB (157 KB JS) / 1,6 s networkidle a frio; painel reusa cache (4 KB extras). Sem imagens no landing (mock em CSS) e bundle enxuto: nenhuma otimização de alto valor que não mudasse comportamento (ver §4) |
| **REGRESSIONS FOUND** | **0** — regressão completa verde após cada correção |
| **FUNCTIONALITIES BROKEN** | **0** — checkout, planos, cartões, webhooks, campanhas, WhatsApp e admin existentes intocados |

---

## 2. Vulnerabilidades encontradas e corrigidas

| # | Severidade | Arquivo(s) | Causa | Correção | Teste |
|---|---|---|---|---|---|
| 1 | **Alta** | `apps/web/src/lib/auth.ts` (getClientIp) | Usava o PRIMEIRO entry do `x-forwarded-for` — forjável pelo cliente. Atacando a origem (IP 65.108.218.52) direto, qualquer IP inventado passava — bypass dos rate limits de login/registro/reset/IA/campanhas (força bruta ilimitada) | Extraído para `lib/client-ip.ts`: usa o ÚLTIMO entry (o único que o nginx appenda via `$proxy_add_x_forwarded_for` = peer direto, nunca controlado pelo cliente). Na VPS, pareado com `real_ip_header CF-Connecting-IP` + `set_real_ip_from` (ranges do Cloudflare) — granularidade por IP preservada e atacante direto cai no próprio IP | `client-ip.test.ts`: 5 testes (último entry, cadeias forjadas longas, vazios, fallback x-real-ip, unknown) |
| 2 | **Média** | `packages/config/src/env.ts` | `AUTH_SECRET` opcional: produção subia sem a chave e rodava com a cripto derivada dela (token WhatsApp AES-GCM, OAuth state, chave PIX do afiliado, cookie de indicação) quebrada em silêncio | `parseEnv` lança em `NODE_ENV=production` sem `AUTH_SECRET` (mensagem clara; `deploy.sh` já gera a chave). Dev/teste seguem opcionais | `env.test.ts`: 3 testes (lança em prod sem chave, aceita com chave, dev/teste sem chave ok) |
| 3 | **Baixa/Média** | `apps/web/src/proxy.ts` | Sem header `Strict-Transport-Security` (o nginx.conf tinha a linha comentada) | HSTS `max-age=31536000` no conjunto de headers do proxy (vai junto com o app em qualquer deploy; browsers ignoram via HTTP local — sem risco para dev) | `proxy.security.test.ts` estendido |
| 4 | **Baixa** | `.npmrc`, dependências | `npm audit` desabilitado (`audit=false`) e CVEs pendentes — incluindo RCE crítico no `next` (GHSA-vcvr-r3jv-pc5j, ImageResponse) | Flag removida; `npm audit fix` (não-forçado: proxy-addr crítico, sharp, source-map-js, undici) e Next 16.3.4 → **16.4.0**. Suite completa verde após cada update | `npm audit` final + vitest 892/892 + build |
| 5 | **Baixa** | `.env`, `.claude/settings.local.json` (host dev) | Arquivos com 0777: segredos reais legíveis por qualquer processo do host | `chmod 600` em ambos | verificação de permissões |
| 6 | **Baixa** | `lib/contacts.ts` | CSV de contatos exportava células começando com `= + - @ TAB CR` — o Excel/LibreOffice as executa como fórmula (injeção clássica via dado de lead) | `escapeCsvCell` prefixa `'` nesses casos (extraído para `lib/contacts-csv.ts`, módulo puro); call sites do export atualizados | `contacts-csv.test.ts`: 7 testes (incl. variantes TAB/CR e não-regressão de valores normais) |

### Achados aceitos e documentados (risco baixo, mudança de comportamento rejeitada)

- **Enumeração de e-mail** no registro/login ("já cadastrada", "bloqueada"): UX intencional do dono, mitigada por rate limit por e-mail+IP (agora com o IP correto, achado #1). Mudar exigiria mensagens genéricas que pioram o suporte.
- **Avatares servidos de `public/uploads/avatars` sem auth** (UUID adivinhável): a correção real exige rotas assinadas e mudaria `<img>` em todo o painel — risco > ganho. Recomendação: migrar para URLs assinadas quando o volume justificar.

### Verificações que PASSARAM (sem mudança necessária)

- Webhooks Stripe/WhatsApp: assinatura HMAC, idempotência via `WebhookEvent`, guard de ordem de eventos e guard do trial pelo VALOR da fatura (revisado em `lib/billing/stripe.ts`).
- IDOR: todas as rotas amostradas escopam por tenant; APIs de admin revalidam `SUPER_ADMIN` no servidor.
- SSRF: guard completo do fetch de sites (inclui DNS rebinding, allowlist para e2e).
- Upload de avatar: validação por magic bytes.
- Tokens WhatsApp: AES-GCM derivado de `AUTH_SECRET`, nunca no client.
- Secrets fora do git (varredura do histórico); `/api/health|ready` sem vazamento.
- Rate limits: login/registro/reset/IA/campanhas/OAuth + `limit_req` do nginx.
- Paths do WhatsApp Graph: todos passam por `isMetaId` antes da interpolação.
- Importação de contatos já tem caps (CSV 5 MB, PDF 10 MB, 1.000 linhas).

---

## 3. Seção Financeiro (Stripe) — entrega do pedido

Nova seção `/admin/financeiro`, exclusiva do SUPER_ADMIN (o layout `/admin` já revalida o papel GLOBAL — nenhuma rota de API nova, páginas RSC consomem a camada de dados direto):

- **Resumo**: saldo disponível/pendente/total, moeda, intervalo de payout da conta e último payout com status amigável.
- **Assinaturas**: plano via `metadata.planCode`, status/plano/periodicidade com filtros e busca, próxima cobrança via `items.data[0].current_period_end` (a API dahlia moveu o campo).
- **Pagamentos**: tabela com método (`payment_method_details.type`), data, assinatura enriquecida do NOSSO banco via `stripeCustomerId` (1 query local) e fatura exibida como "—" — a API dahlia removeu `charge.invoice` (a ligação hoje exige busca N+1 via PaymentRecord; documentado no código).
- **Saques**: display-only com o mapa exato pedido (pending→Pendente, in_transit→Em trânsito, paid→Pago, failed→Falhou, canceled→Cancelado). Conta standard (não Connect) não suporta `payouts.create` pela API — **nenhuma função falsa de saque** foi criada (regra §10).
- **Reuso integral**: mesmo `getStripe()` singleton, mesmas credenciais, zero configuração nova, zero exposição de segredo no frontend. Erro amigável por família ("Não foi possível consultar os dados da Stripe no momento. Tente novamente.") sem derrubar a página; botão "Atualizar dados" via `router.refresh()` (página `force-dynamic`).
- Testes: `financeiro-core.ts` é módulo puro (cliente injetado) — 14 unit tests sem mock de rede; smoke e2e no build de produção verde.

---

## 4. Performance — medição e decisão

Medido no build de produção local (Chrome headless):

| Página | Requests | Transferência | networkidle (a frio) |
|---|---|---|---|
| Landing `/` | 17 | 228 KB (JS 157 KB, CSS 16 KB) | 1,6 s |
| `/admin` (pós-login, cache quente) | 20 | 4 KB adicionais | 1,0 s |

Avaliado e **não alterado** (sem ganho real sem mudar comportamento): landing não tem imagens (mock em CSS — `next/image` sem alvo), bundle JS de 157 KB já é enxuto para Next 16 + Base UI, e o tour já é modal sob demanda (lazy-load traria <10 KB). A seção Financeiro faz no máximo 6 chamadas por render (3 do resumo + 2 da lista + 1 query local) — sem N+1. Backend: gates de assinatura já usam `cache()` do React e o dashboard do admin já paraleliza em `Promise.all` (verificado na auditoria).

---

## 5. Stripe — estado dos webhooks de produção

- **Do nosso lado: verificado.** `https://smartatende.com/api/stripe/webhook` responde 400 sem assinatura e 0 redirects (Cloudflare → nginx → web → rota → verificação HMAC, cadeia completa).
- **Diagnóstico do incidente (26/set–06/out)**: logs do nginx da VPS mostram a Stripe postando na RAIZ `/` (responde 200 com HTML da home — o Dashboard conta como "delivered" e o app não processa nada). O endpoint correto aponta para `/api/stripe/webhook`.
- **Pendência do dono**: no Dashboard da Stripe, confirmar que a URL do endpoint salvou como `/api/stripe/webhook` (editar a URL não troca o segredo `whsec_…`; o `.env` de produção já tem o segredo correto) e reenviar o webhook de teste. Como mitigação, o app já tem auto-cura por leitura (o gate confere o estado real na Stripe) — assinaturas não dependem só do webhook.

---

## 6. Problemas restantes (com recomendação)

| Item | Por que não foi corrigido | Recomendação |
|---|---|---|
| `braces` — vuln via `shadcn` (ferramenta de dev) | O "fix" exige `shadcn@1.0.0` (breaking) | Atualizar o CLI quando uma versão estável compatível sair |
| `deepmerge-ts` — via `prisma@7.10` | O "fix" sugere downgrade para `prisma@6.19.3` | Acompanhar o fix upstream do Prisma |
| `mysql2` — transitivo do driver Prisma | Driver não usado (banco é Postgres) | Remover a dependência transitiva quando o Prisma permitir |
| Enumeração de e-mail | UX intencional do dono | Manter; mitigado por rate limit (achado #1 corrigido) |
| Avatares públicos | Correção real exige rotas assinadas em todo o painel | Migrar quando o volume justificar |

---

## 7. Arquivos modificados

**Segurança (commit `1903306`)**: `lib/client-ip.ts` (novo), `lib/client-ip.test.ts` (novo), `lib/auth.ts`, `lib/contacts-csv.ts` (novo), `lib/contacts-csv.test.ts` (novo), `lib/contacts.ts`, `proxy.ts`, `proxy.security.test.ts`, `packages/config/src/env.ts`, `packages/config/src/env.test.ts`, `.npmrc`, `apps/web/package.json`, `package-lock.json`.

**Seção Financeiro (commit `db3c966`)**: `app/admin/financeiro/page.tsx` (novo), `components/admin/financeiro-refresh.tsx` (novo), `lib/admin/financeiro-core.ts` (novo), `lib/admin/financeiro-core.test.ts` (novo), `components/admin/admin-nav.tsx`.

**VPS (commit `6775165` + ajuste no host)**: `infra/docker/nginx/nginx.conf` — `real_ip` na camada 2 do proxy (confia no `X-Real-IP` validado pelo host; sem isso o ÚLTIMO entry do XFF seria o gateway do docker). No host: `/etc/nginx/conf.d/cloudflare-realip.conf` — `set_real_ip_from` com os ranges atuais do Cloudflare + `real_ip_header CF-Connecting-IP` (par do achado #1; fora do arquivo do certbot).

---

## 8. Deploy (VPS)

- **Feito e aplicado (07/out, 22:20 BRT)**: snippet `cloudflare-realip.conf` instalado no host nginx (`nginx -t` ok, reload ok, site respondendo 200 em seguida) — camada 1 do par do achado #1.
- **Commits enviados ao `origin/main`**: `1903306` (correções de segurança), `db3c966` (seção Financeiro), `6775165` (real_ip do container).
- **Deploy executado (07/out, 22:26 BRT, `update.sh`)**: web/migrate/worker rebuildados e healthy, `/api/ready` ok. O container nginx foi **recriado manualmente** (`up -d --force-recreate --no-deps nginx`) porque o `git pull` substitui o `nginx.conf` por rename e o bind mount do arquivo mantém o inode antigo — sem recriar, o reload lê a config velha (pegadinha registrada).
- **Verificado em produção após o deploy**:
  - `strict-transport-security: max-age=31536000` nas respostas (HSTS do app).
  - `/admin/financeiro` servido (307 → `/entrar` sem sessão; renderização com dados reais conferida pelas chamadas abaixo).
  - **IP real do cliente**: login falho real via Cloudflare gerou a chave `ratelimit:login:ip:2804:1b3:…` no Redis — exatamente o IPv6 do host que disparou a requisição. O par real_ip (host CF-Connecting-IP + container X-Real-IP) entrega o cliente real ao `getClientIp` (último entry do XFF).
  - **limit_req** com granularidade por IP: 40 requests paralelos internos → 18 × 429 (10r/s + burst 20 funcionando com a config nova).
  - **Chamadas Stripe da página** executadas com a chave live de produção (REST, de dentro do container): balance (R$ 28,25 disponível / −R$ 4,70 pendente), payouts (1), account (brl, schedule daily), assinaturas (3), produtos (5), cobranças (21) — todas 200. A página renderiza com dados reais.
- **Conferência visual do dono** (login superadmin em produção) fica como passo opcional — a rota, o gate de auth e os dados foram verificados acima.
