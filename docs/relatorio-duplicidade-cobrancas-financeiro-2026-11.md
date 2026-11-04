# Cobrança duplicada zerada + aba Financeiro — relatório final (nov/2026)

**Escopo:** cada mensalidade (competência) é cobrada exatamente UMA vez — automática ou manual — com verificação no backend antes de cobrar, registro do pagamento no espelho local, bloqueio de re-cobrança, idempotência (chaves Stripe incluídas) e proteção de concorrência; a aba "Cartões" vira **Financeiro** (visão geral, faturas com competência/vencimento/confirmação e links oficiais, gestão do método de pagamento). Nenhuma cobrança real foi executada e nenhum dado de produção foi alterado nos testes.

## 1. Causas raiz encontradas (investigação no código real)

1. **Sem rastreio por competência** — o código só olhava `Subscription.status`. Depois de um pagamento manual, nada registrava "a competência de out/2026 está paga"; um retry/evento seguinte podia cobrar de novo a mesma competência.
2. **`payNowWithCard` sem proteção de concorrência nem idempotência** — dois cliques (ou retry do navegador) geravam duas `payment_intents` para a mesma fatura.
3. **`createCheckoutSession` permitia 2ª assinatura viva** — a verificação de assinatura ativa rodava DEPOIS de `ensurePriceForPlan`, deixando efeitos colaterais na Stripe (product/price) antes de recusar.
4. **Webhooks dependentes da ordem de chegada** — um `payment_failed` atrasado podia regredir o estado de uma fatura já quitada; eventos fora de ordem podiam re-cobrar.
5. **Reembolso não atualizava a fatura** — `charge.refunded` não marcava o espelho, permitindo nova tentativa sobre fatura estornada.

## 2. Correções implementadas

- **`packages/database/prisma/schema.prisma` + migração `20261103211509_add_billing_invoice`** — modelo `BillingInvoice` (espelho 1:1 das faturas Stripe): `stripeInvoiceId @unique`, `@@unique([tenantId, periodStart])` (uma linha por competência), status enum com transições **monotônicas** (`PAID`/`REFUNDED` terminais; falha nunca regride fatura quitada), `paidAt`/`refundedAt`/`attemptCount`/`chargeLeaseUntil`/`issuedAt`. Migração puramente aditiva (tabela + enum + índices novos).
- **`apps/web/src/lib/billing/invoice-core.ts`** (novo) — `decideInvoiceTransition` (máquina de estados monotônica), `claimInvoiceChargeLease`/`releaseInvoiceChargeLease` (CAS sobre `chargeLeaseUntil`, janela `INVOICE_CHARGE_LEASE_MS = 120_000`), `markRefundedInvoiceForCharge`, `syncInvoiceRecordsBatch` (auto-cura que usa as MESMAS regras do webhook: Stripe dizendo "open" nunca reabre fatura quitada no espelho).
- **`apps/web/src/lib/billing/financeiro-core.ts`** (novo) — `loadTenantFinanceiro` (leitura + auto-cura + overview) e `buildTenantFinancialOverview` (última paga, próxima cobrança, abertas/vencidas, histórico); falha HONESTA quando a Stripe não responde — nunca inventa estado.
- **`apps/web/src/lib/billing/stripe.ts`** — `payNowWithCard` agora: verifica competência quitada no espelho ANTES de cobrar (`NOTHING_TO_PAY`), pega o lease CAS (concorrência → `PAYMENT_IN_PROGRESS`), usa chave de idempotência Stripe `pay-now:{invoiceId}:{pmId}:{attempt}` e só confirma sucesso com a resposta da própria Stripe; `createCheckoutSession` tem o guard de assinatura viva rodando ANTES de qualquer escrita na Stripe (recusa sem efeitos colaterais) e chave de idempotência `trial-end:{subId}`.
- **Webhooks** — `apps/web/src/app/api/billing/*`: verificação de assinatura + checagem de evento atrasado contra a Stripe (evento velho é descartado), `invoice.paid`/`payment_failed`/`charge.refunded` aplicados via transições monotônicas do espelho; replay é idempotente; `PAYMENT_IN_PROGRESS` vira 409 com mensagem real.
- **`apps/web/src/app/painel/financeiro/page.tsx`** (novo) + `apps/web/src/app/painel/planos/cartoes/page.tsx` (redirect permanente para `/painel/financeiro`) + `apps/web/src/components/painel/sidebar.tsx` (item **Financeiro**, ícone Wallet, mesmos papéis de gestão).
- **Retries do Stripe: NENHUM foi desativado.** A política de retry da Stripe continua intacta; a janela de retry só age enquanto a fatura está genuinamente aberta (o espelho decide, não a ordem dos eventos).

## 3. Aba Financeiro (substitui "Cartões")

Visão geral (situação da assinatura, última mensalidade paga com data/valor, próxima cobrança com data/valor, faturas abertas/vencidas, histórico de pagamentos, método de pagamento atual), **Faturas** (todas, com competência, emissão, vencimento, valor, status, confirmação de pagamento, links OFICIAIS ver/baixar vindos da Stripe — ausência honesta quando não existem; nenhum botão de cobrança por linha) e **Método de pagamento** (bandeira/4 dígitos/validade, adicionar, definir padrão, substituir, remover, confirmação do método da próxima cobrança; coleta oficial da Stripe — nenhum número/CVV no banco, nenhuma chave secreta no client). Tudo lido no SERVIDOR escopado pelo `tenantId` da sessão (anti-IDOR); operações financeiras em `AuditLog` sem dados sensíveis.

## 4. Testes — resultados REAIS (executados nesta máquina)

| Camada | Resultado |
|---|---|
| Vitest (suíte completa) | **1415/1415 verdes** (execução final; `exit 0`) |
| — Novos: `billing-duplicate-charge.integration.test.ts` | 5/5 (falha→PAST_DUE→pagamento manual→NOTHING_TO_PAY no retry; evento atrasado inócuo; replay idempotente; competência seguinte intacta; concorrência 1 ok + 1 `PAYMENT_IN_PROGRESS` com `pay` chamado 1×; anulada bloqueia; reembolso PAID→REFUNDED bloqueia re-pagamento; assinatura viva na Stripe → `PlanChangeError` sem `checkout.sessions.create`) |
| — Novos: `billing-duplicate-charge.security.test.ts` | 4/4 (dois tenants, MESMA competência: histórico/overview/auto-cura escopados por tenant; `isTenantPeriodSettled` por dono) |
| — Novos: `financeiro.integration.test.ts` | 2/2 (auto-cura espelha faturas da Stripe com links oficiais fundidos; Stripe "open" NUNCA reabre quitada no espelho) |
| — Novos: `financeiro-core.test.ts` (unit) | 6/6 (overview: última paga, próxima cobrança por fatura aberta ou ciclo, vencidas) |
| — Novos: `invoice-core.test.ts` (unit) | 11/11 (transições monotônicas, lease CAS, reembolso, auto-cura) |
| Typecheck | **5/5 tarefas, fresco** (`--force`, 0 cache) |
| Lint | **0 erros**, 10 warnings pré-existentes |
| E2E (suíte completa, Chrome, workers=1) | **81 passed, 1 skipped, 0 failed** (12,2 min) |
| — Novo: `tests/e2e/specs/financeiro.spec.ts` | 3/3 — Stripe REAL em modo de teste (customer criado/apagado, lista vazia, NENHUMA cobrança): visão geral honesta do espelho (Em dia, R$ 49,00, 1 fatura aberta, Paga × Em aberto, 0 botões de cobrança, nenhum cartão salvo); customer inexistente → erro genérico SEM inventar estado; mobile 390px sem rolagem horizontal |
| — `plans.spec.ts` + `mobile.spec.ts` atualizados | 17/17 (redirecionamentos para `#planos`, menu **Financeiro**) |

**Flake observado (fora do escopo, pré-existente, relatado com honestidade):** em 1 de ~6 execuções completas do vitest hoje, `realtime-stream.integration.test.ts` (SSE/Redis) estourou a janela de 2s de um frame sob carga — teste de tempo, sem relação com billing; a execução final ficou 1415/1415 e o arquivo não foi alterado.

## 5. Diagnóstico de ambiente (não era bug do código)

Todos os e2e de REGISTRO quebravam: o dev server (de pé há horas, com muitas edições de arquivos) entrou no **loop infinito de HMR** — cada load disparava "[Fast Refresh] rebuilding" e recarregava a página (~4 nav/s; formulários nunca hidratavam). Não era loop de compilação (log quieto) nem redirect (todos os GET 200). **Causa: estado velho do watcher do Turbopack no processo antigo. Fix: reiniciar o `next dev`** — o loop sumiu na hora. Registrado na memória de gotchas do dev server. Detalhe do spec: o Stripe SDK usado pelo e2e NÃO aceita `apiVersion` arbitrário no construtor (o app usa `new Stripe(key)` sem versão) — o spec foi corrigido para o mesmo padrão.

## 6. Riscos residuais (honestos)

- O espelho `BillingInvoice` começa vazio nos tenants existentes: a auto-cura da leitura do Financeiro (e o fluxo de pagamento, que verifica a competência ANTES de cobrar) preenche o espelho sob demanda; faturas históricas antigas da Stripe serão espelhadas na primeira leitura (regras monotônicas preservam qualquer quitada).
- Tenant com fatura PAGA na Stripe mas espelho ainda vazio + competência sem vencimento: a primeira leitura espelha antes de qualquer cobrança manual (a ordem no código garante a sincronização antes da decisão).
- Fluxo Evolution (QR Code) não participa deste módulo; nada foi alterado lá.
- Stripe retries seguem ativos, como exigido — o risco de dupla cobrança passa a ser contido pelo espelho, não pela ausência de retry.

## 7. Deploy — APLICADO E VERIFICADO na VPS (03/nov/2026, 587f771)

O stack real fica em **`/opt/smartatende`** (`/home/AtendeIA` existe mas é um checkout antigo, não usado). Compose em `/opt/smartatende/infra/docker` (base + override de produção).

1. `git pull --ff-only` → **587f771** (fast-forward limpo).
2. `docker compose up -d --build web worker migrate` → **web** e **worker** rebuildados e `healthy`; serviço **migrate** saiu com **exit 0**.
3. Migração **`20261103211509_add_billing_invoice` no TOPO de `_prisma_migrations` em produção** (verificado via psql no container do postgres).
4. `docker compose up -d --force-recreate nginx` → **healthy**.
5. Smoke test em produção: `https://smartatende.com/` → **200**; `/registrar` → **200**; `/painel/financeiro` anônimo → **307 → /entrar** (guard de sessão); `/painel/planos/cartoes` (rota legada) anônimo → **307 → /entrar**; logs do web dos últimos 5 min **limpos** (sem erros).

Nenhuma cobrança foi executada em produção; nenhum dado de produção foi alterado (a migração só cria tabela/enum/índices novos).
