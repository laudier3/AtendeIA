# E-mails (Resend) — Fase 8

Sistema de e-mail transacional + campanhas de marketing via **Resend** (spec §14, §18, §21, §30–§32, §35, §36). Nenhum SDK: `fetch` puro, um único ponto HTTP (`lib/email/mailer.ts`).

## Configuração (env)

| Variável | Necessária | Observação |
| --- | --- | --- |
| `RESEND_API_KEY` | Sim (para enviar) | Chave da API do Resend (`re_...`). Opcional no `parseEnv`. |
| `RESEND_FROM` | Sim (para enviar) | Remetente verificado no Resend, ex.: `smartatende <no-reply@seudominio.com>`. `RESEND_FROM=` vazio no `.env` é tratado como ausente (preprocess). |

**Degradação honesta (spec §40)**: `isMailerConfigured()` = `RESEND_API_KEY` **E** `RESEND_FROM` (ambos com `.trim()`). Sem os dois:

- E-mails transacionais são gravados como `NOT_CONFIGURED` no EmailLog (nada enfileirado) e os fluxos seguem sem travar o usuário — cadastro abre sessão direto (sem gate de verificação), reset mostra o aviso honesto "O envio de e-mails não está configurado neste ambiente. Entre em contato com o suporte." e campanhas **não são criadas** (falha-fechada, mensagem honesta).
- O card Resend em `/painel/integracoes` mostra "Não configurada" com as duas variáveis listadas.

## Arquitetura do envio

```
sendEmail (service, server-only, NUNCA lança)
  └─ renderiza template (html vive só no payload do job — nunca no banco)
  └─ grava EmailLog PENDING (ou NOT_CONFIGURED sem mailer)
  └─ enfileira na fila BullMQ `emails` (jobId = emailLogId → idempotente)
       └─ worker (concurrency 5, attempts 5, backoff exponencial 5s)
            └─ sender.ts (núcleo compartilhado, sem server-only/next/*)
                 ├─ re-checa opt-out por recipient (descadastro entre enfileirar e processar)
                 ├─ mailer.ts → POST https://api.resend.com/emails (AbortController + timeout 15s, erros sanitizados por status)
                 ├─ SENT → providerMessageId + attemptCount + incrementEmailUsage
                 └─ última tentativa falha → FAILED sanitizado + job na DLQ `emails-dlq` (sem consumer; inspeção operacional)
       └─ Redis fora do ar → fallback síncrono fire-and-forget (mesmo sender.ts), catch final → FAILED sanitizado
```

- `sender.ts` é o **único** implementador do envio: worker e fallback síncrono usam a mesma função (uma implementação, dois callers).
- `attemptCount` incrementa no início de cada processamento — reflete todas as tentativas.
- Envio **nunca** bloqueia registro/login/webhook da Stripe (sempre `void sendEmail(...).catch(() => {})` após o estado persistir).
- Job `failed` do BullMQ 5.81: `job.attemptsMade` só incrementa no `moveToFailed` — durante a execução a última tentativa é `attemptsMade + 1 >= attempts`.

## Templates (9 ativos)

| Template | Enum | Gatilho |
| --- | --- | --- |
| Welcome | `WELCOME` | Cadastro concluído (com mailer: junto do link de verificação) |
| VerifyEmail | `VERIFY_EMAIL` | Cadastro com mailer (token 24h) + reenvio pelo login |
| PasswordReset | `PASSWORD_RESET` | Link de recuperação (token 60min, single-use) |
| PasswordChanged | `PASSWORD_CHANGED` | Senha redefinida com sucesso |
| SubscriptionCreated | `SUBSCRIPTION_CREATED` | `checkout.session.completed`; `invoice.paid` vindo de CANCELED |
| SubscriptionRenewed | `SUBSCRIPTION_RENEWED` | `invoice.paid` vindo de PAST_DUE |
| SubscriptionCanceled | `SUBSCRIPTION_CANCELED` | `customer.subscription.deleted` |
| PaymentFailed | `PAYMENT_FAILED` | `invoice.payment_failed` com transição de status |
| Marketing | `MARKETING` | Campanha enviada (com link de descadastro por destinatário) |

Diferidos (honestamente): Appointment*/TeamInvitation dependem de F3/convites (inexistentes).

## Fluxos com rate limits

| Fluxo | Rate limit | Chave Redis |
| --- | --- | --- |
| Pedido de reset de senha | 3 / 15 min (e-mail + IP) | `ratelimit:password-reset:email:{sha256}` e `:ip:` |
| Reenvio de verificação | 3 / 15 min (e-mail + IP) | `ratelimit:email-verify:...` |
| Submit de token de reset | 5 / 15 min (por tokenHash) | `ratelimit:reset-token:{hash}` — anti brute-force mesmo com token válido |
| Campanha | 5 / hora (por tenant) | `ratelimit:campaigns:{tenantId}` — vive no `dispatchCampaign`, nunca na action (evita contagem dupla) |

Limites como constantes nomeadas em `lib/rate-limit.ts` (`EMAIL_RATE_LIMITS`) — tuning por env fica na F11.

**Anti-enumeração**: pedido de reset sempre responde genérico ("Se este e-mail estiver cadastrado…"), mesmo para e-mail inexistente (nada é gravado); única exceção é o estado honesto de mailer não configurado.

## LGPD

- **Minimização**: `EmailLog` nunca armazena HTML — só template/to/subject/status/erro sanitizado. O corpo renderizado vive apenas no payload efêmero do Redis. Tokens crus só existem no e-mail; o banco guarda sha256 (`EmailVerificationToken`, `PasswordResetToken`, `optOutTokenHash`). `AuditLog` nunca carrega token nem e-mail/conteúdo de campanha (`campaign.send` grava só `{recipientCount}`; `marketing.optout` só `tenantId`).
- **Consentimento por destinatário**: campanha exige checkbox de consentimento no form (schema `z.literal('on')`) e grava `consentedAt` em cada `CampaignRecipient`.
- **Opt-out por controlador**: `MarketingOptOut` é `@@unique([tenantId, emailHash])` (sha256 do e-mail minúsculo) — o descadastro do tenant A nunca bloqueia o tenant B. Link de descadastro por destinatário (`/api/descadastro?token=…`), idempotente, resposta pública sem revelar se o e-mail existiu.
- **Retenção**: contador mensal de envios em `EmailUsage` (incrementado só em SENT) sobrevive a qualquer poda futura de logs (poda/env-tuning na F11).

## Campanhas (marketing simples)

`dispatchCampaign` falha-fechada, nessa ordem: mailer configurado → rate limit por tenant → cota mensal do plano (`Plan.limits.campaignsPerMonth`: Starter 1, Pro 5, Business 20; conta `Campaign.sentAt` no mês) → filtro de opt-out **antes** de criar qualquer linha → transação Campaign (SENT) + Recipients (PENDING, consentedAt, só o hash do token) + audit → `sendEmail MARKETING` por destinatário válido. Todos com opt-out → `{sent: 0}` sem criar campanha (não consome a cota). Página `/painel/campanhas` (OWNER/ADMIN/MANAGER) mostra histórico real, uso do mês (`getEmailUsage`) e cota.

## Setup de domínio no Resend

1. Criar a chave em resend.com → `RESEND_API_KEY` no `.env`.
2. Verificar o domínio do remetente (DNS: SPF + DKIM) — sem verificação, todo envio falha com 422.
3. `RESEND_FROM` com um endereço desse domínio, ex.: `smartatende <no-reply@seudominio.com>`.
4. Opcional: webhook de bounce/entregabilidade — **diferido** (não implementado).

## Troubleshooting

- **422 do Resend**: domínio do `RESEND_FROM` não verificado (ou remetente inválido). Verificar SPF/DKIM no painel do Resend.
- **401 do Resend**: chave inválida ou revogada. Conferir `RESEND_API_KEY`.
- **Emails `PENDING` acumulando**: worker de e-mail parado. Subir com o bundle (`npm run worker:start` ou o serviço do compose) e conferir que o `health-ping` volta a gravar `worker:last-ping` no Redis.
- **Worker durante testes**: o worker deve estar **parado** durante integration/e2e (as filas reais pertencem aos testes). No dev, a fila é drenada pelo worker real.

## Estratégia de testes

- **Unit**: templates/registry, `buildOptOutLink`, `emailHashOf`, `EMAIL_TEMPLATE_TO_ENUM`, rate-limit core, parseEnv com `RESEND_FROM=` vazio.
- **Integration** (Postgres/Redis reais, **fetch sempre mockado** — nunca toca api.resend.com): `email-flow` (verificação/reset com worker de teste drenando a fila real `emails`), `email` do worker (retry 2x→SENT, falha total→FAILED+DLQ, opt-out re-checado, idempotência), `billing` (mailer **ausente** de propósito — EmailLog NOT_CONFIGURED sem enfileirar; a fila real pertence ao email-flow), `campaigns` (**mailer com chaves falsas + fila mockada** `enqueueEmail → true` — a lógica completa roda sem tocar a fila real nem a rede).
- **Security**: reset (superfície zero sem mailer, single-use, revogação total, expiração, isolamento entre usuários, brute force com token válido, token cru ausente do banco/logs), campanhas (opt-out por controlador, rate limit por tenant com tenant dedicado, audit sem PII).
- **E2E** (Playwright, `next start`): ramificado por `MAILER_CONFIGURED` — sem Resend exercita a degradação honesta (reset e campanha mostram o aviso, nada gravado); com Resend, mensagens genéricas de anti-enumeração. Links inválidos (reset/confirmação/descadastro) têm desfecho determinístico nos dois ambientes.
