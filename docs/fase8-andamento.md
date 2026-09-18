# Fase 8 (Resend/E-mails) — andamento e retomada

> Arquivo de checkpoint. Plano completo aprovado: `/root/.claude/plans/indexed-churning-dongarra.md`
> Tarefas no task list: #1–#6 desta sessão (= antigos #36–#43). Data do último checkpoint: 2026-09-02.

## Estado atual

> ✅ **Fase 8 concluída** (2026-09-02): #36–#43 entregues com todos os gates verdes. Restam
> apenas as pendências do usuário (chaves Resend reais) para o teste de envio de verdade.


- ✅ **#36 Schema + migração + seed** — enums EmailTemplate/EmailStatus/CampaignStatus/CampaignRecipientStatus,
  models EmailLog/EmailVerificationToken/PasswordResetToken/Campaign/CampaignRecipient/MarketingOptOut/EmailUsage,
  AuditLog.metadata Json?. Migração `20260902050532_20260902020529_auto` aplicada; seed demo com `emailVerifiedAt`.
- ✅ **#37 Núcleo lib/email** — `apps/web/src/lib/email/{config,mailer,tokens}.ts`, `templates/` (layout + 9 templates + index/registry),
  `EMAIL_TEMPLATE_TO_ENUM` sem import de Prisma; schemas novos em `packages/validation/src/schemas.ts`
  (requestPasswordReset/resetPassword/resendVerification/campaign; `passwordRule` exportado);
  `RESEND_FROM` opcional em `packages/config/src/env.ts`; `QUEUES.emails/emailsDlq` em constants.ts;
  `.env`/`.env.example` com bloco Resend vazio. Gate verde: lint --force, typecheck, unit 146/146.
- ✅ **#38 Fila + worker + service + sender + usage** (gate verde: lint --force, typecheck, unit 147/147,
  integration 48/48, bundle ESM boots + shutdown limpo):
  - `lib/email/{queue,usage,sender,service}.ts` + `emailHash` em tokens.ts.
  - `worker/email-processor.ts` novo (`createEmailProcessor({ dlq })`: relança p/ retry; última tentativa →
    `markEmailFailed` + job na DLQ com erro sanitizado; retorna `{ id: 'dead-letter' }`).
  - `worker/index.ts`: filas `emails` (concurrency 5) + `emails-dlq`, handlers completed/failed em ambos.
  - `worker:build` → ESM (`.worker/index.mjs`) com `--banner:js` createRequire (ver descobertas abaixo).
  - `worker/email.integration.test.ts` novo: fila própria `emails-test-<runId>`, fetch sempre mockado,
    RESEND_* set/deletado ao redor, oblitera filas reais antes/depois. 4 testes: retry 2x→SENT
    (attemptCount 3 + providerMessageId + EmailUsage 1); falha total→FAILED sanitizado+DLQ; opt-out
    re-checado→OPTED_OUT sem fetch; re-processamento de SENT pulado (idempotência).
  - `sender.ts`: attemptCount incrementa no INÍCIO de cada processamento (reflete todas as tentativas).
  - `service.ts`: spreads condicionais (exactOptionalPropertyTypes) + `EmailJobData` tipado no job.
  - `env.ts`: `RESEND_FROM` com preprocess vazio=ausente (placeholder `RESEND_FROM=` no `.env` não
    quebra o parseEnv) + teste novo (147 unit).
- ✅ **#39 Verify + welcome + gate** (gate verde: lint --force, typecheck, unit 152/152,
  integration 52/52 — email-flow.integration.test.ts novo com worker de teste drenando a fila real
  `emails` + fetch capturado + rota real confirmar-email: ok/reuso/expirado/inexistente/degração):
  - `lib/email/flows.ts` novo (server-only, nunca lança): `sendVerificationEmail` (token 24h
    hash-only + VERIFY_EMAIL), `confirmEmailVerification` (claim atômico → emailVerifiedAt +
    audit `user.email_verified`), `isLoginBlocked` (só com mailer configurado), `resendVerification`
    (anti-enumeração; 'not-configured' honesto).
  - `app/actions/auth.ts`: register retorna `{userId, tenantId}`; WELCOME nos dois caminhos;
    com mailer → sem sessão + redirect `/verificar-email?email=…` (fora do try/catch); login com
    gate antes do audit/sessão → `{ message, requiresEmailVerification: true }`.
  - `app/actions/email.ts` novo: `resendVerificationAction` (rate limit 3/15min email+ip).
  - Rota `app/api/auth/confirmar-email/route.ts` (GET público, NextResponse.redirect).
  - Páginas: `(auth)/verificar-email/page.tsx`; `(auth)/entrar/page.tsx` com banners
    `confirmacao=ok|invalida` + `senha-alterada=1`; forms: `resend-verification-form.tsx`,
    login-form com e-mail controlado + form de reenvio FORA do `<form>` (nunca aninhar),
    fields.tsx com value/onChange + Banner + FormMessage ok.
  - Rate limits novos (chaves no core, política no wrapper): `checkPasswordResetRateLimit`/
    `checkEmailVerifyRateLimit` (3/15min email+ip), `checkResetTokenRateLimit` (5/15min),
    `checkCampaignRateLimit` (5/hora) + `EMAIL_RATE_LIMITS` nomeados + unit `rate-limit-core.test.ts`.
  - Ajuste em `worker/email.integration.test.ts`: removeu obliteração das filas reais (quem
    enfileira nelas é o email-flow — obliteração cruzada apagaria jobs do worker de teste dele).
- ✅ **#40 Recuperação de senha completa** (gate verde: lint --force, typecheck, unit 152/152,
  integration 57/57, security 40/40):
  - `lib/email/flows.ts`: `requestPasswordReset` (anti-enumeração: 'sent' p/ desconhecido/sem
    passwordHash sem gravar nada; 'not-configured' honesto sem mailer), `resetPassword`
    (claim atômico → hash novo + `session.deleteMany` REVOGANDO TODAS as sessões (spec §7) +
    audit `user.password_changed` + PASSWORD_CHANGED; 'ok'|'invalid' nunca lança),
    `validateResetToken` (só exibição da página, NÃO consome).
  - `app/actions/password-reset.ts` novo: `requestPasswordResetAction` (rate limit 3/15min
    email+ip antes da consulta) e `resetPasswordAction` (rate limit 5/15min por tokenHash +
    `redirect('/entrar?senha-alterada=1')` fora de try/catch).
  - Páginas `(auth)/recuperar-senha` e `(auth)/redefinir-senha` (validação server-side do
    token sem consumir; inválido → Banner genérico; token no input hidden do form).
  - Forms clientes `forgot-password-form.tsx`/`reset-password-form.tsx`.
  - `email-flow.integration.test.ts` +5: reset completo (link no HTML capturado → senha nova
    confere, sessões zeradas, audit, PASSWORD_CHANGED, reuso → invalid, varredura LGPD),
    desconhecido → nada persiste, expirado → invalid, rate limits 4º pedido e 6ª tentativa
    de token bloqueados.
  - `password-reset.security.test.ts` novo (+7): sem mailer nada é cunhado (superfície zero),
    single-use, revogação total, expiração, isolamento entre usuários, brute force bloqueado
    mesmo com token VÁLIDO, token cru ausente de banco/EmailLog/AuditLog.
- ✅ **#41 E-mails de pagamento no webhook Stripe** (gate verde: lint --force, typecheck,
  integration 61/61, unit+security 192/192):
  - `lib/billing/stripe.ts`: `getTenantOwnerRecipient` (userTenant role OWNER + tenant.plan.name)
    + `sendOwnerPaymentEmail` genérico (K extends EmailTemplateKey; resolve owner → sendEmail).
    Disparos SEMPRE `void … .catch(() => {})` após o claim/estado persistir: checkout.completed →
    SUBSCRIPTION_CREATED; subscription.deleted → SUBSCRIPTION_CANCELED; invoice.payment_failed
    com transição → PAYMENT_FAILED (manageLink `/painel`); invoice.paid — anterior PAST_DUE →
    SUBSCRIPTION_RENEWED, anterior CANCELED → SUBSCRIPTION_CREATED, ACTIVE → nada (checkout já
    avisou). Transição guardada por `previousStatus !== status` (replay/invoice repetida não
    reenviam).
  - `billing.integration.test.ts` +4: baseline por template com `vi.waitFor` (os envios são
    fire-and-forget por contrato — o teste espera o EmailLog alcançar a contagem; isso drena
    também os envios dos testes anteriores do arquivo, mesmo tenant). **Decisão de teste**:
    mailer AUSENTE de propósito (EmailLog NOT_CONFIGURED sem enfileirar) — a fila real `emails`
    pertence ao teste do email-flow; obliteração cruzada apagaria jobs do worker de teste dele
    (mesma lição da #39). O caminho PENDING→SENT já é coberto pelo worker/email-flow.
- ✅ **#42 Campanhas** (gate verde: lint --force, typecheck, unit 156/156,
  integration 67/67, security 44/44):
  - `lib/email/campaigns.ts` novo (server-only): `emailHashOf`, `buildOptOutLink` (puro,
    testável), `isOptedOut`, `CampaignMonthlyLimitError` (erro honesto com o limite no texto),
    `dispatchCampaign` → `{sent, optedOut}` falha-fechada: mailer configurado → rate limit
    (5/hora por tenant — vive AQUI, nunca na action, para não contar em dobro) → limite mensal
    `plan.limits.campaignsPerMonth` (conta Campaigns do mês; `limits` é Json → cast antes do
    índice) → filtro de opt-out por (tenant, emailHash) ANTES de criar qualquer linha →
    transação Campaign (SENT + sentAt + sentBy) + Recipients (consentedAt + SÓ o sha256 do
    token de descadastro; token cru vive num Map em memória até o payload do job) → audit
    `campaign.send` com metadata SÓ `{recipientCount}` (spec §31) → `sendEmail MARKETING` por
    destinatário válido com `recipientId` e `optOutLink`. Todos com opt-out → `{sent:0}` sem
    criar campanha (não consome a cota mensal).
  - `app/actions/campaigns.ts` novo: `sendCampaignAction` — sessão (redirect /entrar fora de
    try/catch), `canManageTenant` (OWNER/ADMIN/MANAGER), zod `campaignSchema` (consent
    `z.literal('on')` obrigatório — LGPD §12), parse dos destinatários na action (split
    `[\n,;]+`, trim+lowercase, dedupe, máx. 500, e-mail inválido → erro de campo com o item),
    dispatchCampaign com erros conhecidos → mensagens honestas (MailerNotConfiguredError /
    FixedWindowRateLimitError / CampaignMonthlyLimitError), resto propaga; sucesso →
    `revalidatePath('/painel/campanhas')` + mensagem ok com contagem de ignorados.
  - `app/painel/campanhas/page.tsx` novo: RSC com `canManageTenant` (senão redirect /painel),
    form + histórico (últimas 20 com nº de destinatários) + "e-mails enviados este mês"
    (`getEmailUsage`) + cota mensal (`sentThisMonth`/limite) passada ao form (botão desabilita
    no limite).
  - `components/painel/campaign-form.tsx` novo: useActionState; assunto TextField + conteúdo e
    destinatários em `<textarea>` locais (TextField é só input) + checkbox de consentimento
    com erro próprio + FormMessage ok; spread condicional no `ok` (exactOptionalPropertyTypes).
  - `app/api/descadastro/route.ts` novo (GET público, NextResponse.redirect): token → sha256 →
    findUnique por `optOutTokenHash` (**CampaignRecipient NÃO tem tenantId próprio — o tenant
    vem via relação `campaign`**) → transação upsert MarketingOptOut + updateMany
    PENDING→OPTED_OUT + audit `marketing.optout` SEM PII (só tenantId) → redirect
    `?status=ok|invalido`. Idempotente (reabrir o link não duplica).
  - `app/descadastro-confirmado/page.tsx` novo: público, AuthCard + Banner ok/invalido (nunca
    revela se o e-mail existiu), mesmo casca centralizada do (auth) layout inline.
  - Sidebar: item Campanhas (Megaphone) com `roles: ['OWNER','ADMIN','MANAGER']` — NAV_ITEMS
    é `as const`, filtro inline com `'roles' in item` + cast do tuple para `readonly string[]`
    (o papel da sessão é string). Header `titleFor` ganha /painel/campanhas → 'Campanhas'.
    Card Resend das integrações: `configured` agora exige chave E remetente, envNames com os
    dois e descrição atualizada (inclui campanhas).
  - Testes: `campaigns.unit.test.ts` novo (+4: buildOptOutLink com APP_URL/NEXT_PUBLIC/sem
    base + emailHashOf normaliza); `campaigns.integration.test.ts` novo (+6): **mailer com
    chaves FALSAS + fila MOCKADA (`enqueueEmail → true`)** — a lógica completa roda de verdade
    (rate limit, limite mensal, opt-out, transação, EmailLog PENDING por destinatário) sem
    tocar a fila real `emails` (que pertence ao email-flow) nem a rede; plano próprio com
    `campaignsPerMonth: 2` (limite mensal determinístico); rota REAL /api/descadastro com
    token conhecido (o banco só tem o hash — o teste monta o destinatário direto) →
    opt-out+audit+redirect ok, idempotência relativa (o tenant já tem opt-outs de testes
    anteriores), token inválido/ausente → invalido sem criar nada; `campaigns.security.test.ts`
    novo (+4): opt-out de A não bloqueia B (controle por controlador), rate limit por tenant
    com TENANT DEDICADO (contador zerado — o loop herda despachos anteriores do mesmo tenant),
    audit sem e-mails/conteúdo (orderBy createdAt desc — testes anteriores também auditam o
    mesmo tenant), consent obrigatório no schema.
- ✅ **#43 E2E + docs + gate final** (gate final verde: lint --force 5/5 + eslint tests,
  typecheck, unit+integration 267/267, security 44/44, build, E2E 26/26 no next start da 3100):
  - `tests/e2e/specs/email.spec.ts` novo (+5): recuperar-senha ramificado por `MAILER_CONFIGURED`
    (com Resend → anti-enumeração genérica; sem → aviso honesto), token inválido de reset,
    `?confirmacao=invalida` no /entrar, página de campanhas com envio honesto (sem mailer →
    nada criado + "Nenhuma campanha enviada"), /api/descadastro inválido → banner público.
    Fix no strict mode: label "Destinatários" com `{ exact: true }` (o label do consentimento
    também contém a palavra).
  - `auth.spec.ts` e `plans.spec.ts` ramificados: com mailer o registro cai em /verificar-email
    (sem sessão) e a fixture `markEmailVerified` verifica direto no banco antes do login.
  - `docs/resend.md` novo (§36): env/degração honesta, arquitetura (service → fila → worker →
    sender compartilhado → Resend; fallback síncrono; retry/backoff/dlq), 9 templates e
    gatilhos, rate limits nomeados, LGPD (minimização/consentimento/opt-out por controlador/
    retenção), setup de domínio, troubleshooting (422/401/PENDING acumulado; worker parado em
    integration/e2e) e estratégia de testes (fila mockada + chaves falsas, billing sem mailer).
  - `architecture.md`: 9 linhas novas no log de decisões (sem SDK, fila+dlq, tokens hash-only,
    EmailLog sem conteúdo, opt-out por controlador, gate degradável, e-mails de pagamento só
    em eventos novos, campanha com cota do plano, fila mockada nos testes, limites nomeados),
    fluxo de requisição com os novos endpoints, estratégia de testes com a ramificação de
    e-mail e escopo diferido sem F8 (F9 = campanhas avançadas, com a simples já entregue).
  - Gate final completo: `npx turbo run lint --force` 5/5 → typecheck → `npm run test`
    267/267 → `npm run test:security` 44/44 → `npm run build` → derrubado o `next start`
    antigo da 3100 (pid via `ss -ltnp`; 3000 intocada) e servido o build novo → `npm run
    test:e2e` 26/26 (worker do compose parado durante a suíte e religado depois; worker é
    container supervisionado — respawna ao matar o processo no host). `.env.example` com o
    bloco Resend conferido.

## Descobertas importantes (worker bundle)

1. O client Prisma gerado usa `import.meta.url` no topo → `--format=cjs` crashava
   (`fileURLToPath(undefined)`). Solução: ESM + wildcard `@prisma/*` externo + `@node-rs/argon2` externo.
2. **ESM sozinho NÃO basta**: deps CJS embutidas no bundle (ex.: `dotenv` de @smartatende/config) usam
   `require('fs')` que o esbuild preserva com shim de runtime — em saída ESM não há `require` →
   `Error: Dynamic require of "fs" is not supported` (repro mínimo confirmado; issue esbuild #1921).
   Fix validado: `--banner:js="import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"`.
3. BullMQ 5.81 `job.attemptsMade` só incrementa no `moveToFailed` — durante a execução N vale N-1.
   Última tentativa = `attemptsMade + 1 >= attempts`.
4. `RESEND_FROM=` vazio no `.env` (placeholder) quebrava `parseEnv` (min(3)) → preprocess vazio=ausente.

## Padrões a respeitar

- Prisma: `import { prisma } from '@smartatende/database'` (proxy lazy; precisa `loadEnvFile()` antes).
- Worker-safe = sem `server-only`/`next/*` (queue/mailer/templates/config/tokens/usage/sender/email-processor são).
- `sendEmail` NUNCA lança; enfileira `jobId = emailLogId`; sender idempotente (pula ≠ PENDING).
- EmailLog SEM conteúdo HTML (LGPD §31); token cru só no e-mail; AuditLog sem tokens.
- Testes: unit sem rede/banco; integration com banco real + fetch SEMPRE mockado + RESEND_* setado/deletado
  ao redor + obliterar filas reais `emails`/`emails-dlq` em beforeAll/afterAll; worker parado durante
  integration/e2e. Gates: `npx turbo run lint --force` (não `npm run lint`), typecheck, vitest por projeto
  (sempre da raiz do monorepo — vitest acha 0 arquivos se rodar de apps/web).
- Portas: dev/e2e 3100; NUNCA mexer na 3000 (outro projeto). `.env` tem segredos reais — nunca ecoar.

## Pendências do usuário (não bloqueiam a Fase 8)

`DEEPSEEK_API_KEY`, `RESEND_API_KEY` e `RESEND_FROM` ainda vazios no `.env` — preencher quando quiser testar de verdade.
