# Relatório — Pré-prontuário automático vinculado aos agendamentos da IA (out/2026)

**Data:** 25/out/2026 · **Escopo:** spec integral do dono — pré-prontuário 1:1 criado pelo BACKEND quando o agendamento da IA é confirmado de verdade, com status por dados pendentes, revisão humana auditada, indicadores no painel, coleta de CPF com validação matemática, LGPD (mínimo necessário, fonte única, máscara só na apresentação) e regras de IA (nunca inventar, nunca confirmar pré-prontuário, ambíguo → revisão humana).

---

## A. Resumo executivo

**Estado geral:** implementado e verde — **1.380 testes vitest** (2 rodadas consecutivas completas), typecheck do monorepo verde, build de produção verde, bundle do worker verde. Suíte e2e completa validada ao final (ver seção E).

**Mecanismo central:** o pré-prontuário só nasce quando o **backend confirma o agendamento** (CONFIRMED direto na reserva da IA, ou na transição PENDING→CONFIRMED feita pela empresa). A IA nunca confirma a criação — o prompt proíbe explicitamente; o núcleo é idempotente por chave natural (`appointmentId @unique`), replay/retry/evento duplo nunca duplica; falha de infraestrutura cai na fila BullMQ (retry/backoff) e, esgotada, vira notificação deduplicada `PRECHART_ERROR` no sino.

**Correções de caminho:**

| # | Problema | Severidade | Estado |
|---|----------|-----------|--------|
| 1 | Cadência de reabertura do modal de configuração (parte 2): reabria a cada reload/navegação em vez de "a cada 5 minutos EXATOS" — timestamp do último fechamento (localStorage, conveniência de UI — o status continua vindo do servidor) + timer com o tempo RESTANTE (reload no meio não atrasa a cadência) | Média | ✅ corrigido; e2e de planos adaptado (fecha o modal após o reload — fechar NUNCA marca completo) |
| 2 | `savePreChartAction` sem tratamento do índice único parcial de CPF: CPF que já pertencesse a outro contato do tenant estourava P2002 sem mensagem honesta | Média | ✅ corrigido: erro claro "Este CPF já pertence a outro contato da sua empresa.", nada é salvo |

---

## B. O que foi entregue

### B.1 Banco (Prisma + migração `20261025171721_prechart`)

- **`enum PreChartStatus`**: `DRAFT` (aguardando dados obrigatórios) → `PENDING_REVIEW` (completo, aguardando revisão) → `REVIEWED` (revisão humana com QUEM e quando).
- **`model PreChart`** — 1:1 com o agendamento: `appointmentId String @unique` (chave natural = idempotência estrutural), snapshot `clientName`, `missingFields Json` (contato | nome | cpf), `reviewedById/At`, índices `[tenantId, status]` e `[contactId]`. **Não guarda CPF** — o documento vive só em `Contact.document`.
- **`Contact.document`** (CPF só com dígitos) + **`Contact.birthDate`**; **índice único PARCIAL** `Contact(tenantId, document) WHERE document IS NOT NULL` (unicidade por tenant sem conflitar contatos sem CPF — a coluna nasceu vazia, sem duplicata possível).
- **`Service.requiresDocument`**: quando true, o pré-prontuário nasce DRAFT até o CPF existir no contato (e a IA pede o documento na conversa).
- **`Appointment.clientReason/clientObservations`**: motivo e observações iniciais do cliente (fonte única — o PreChart não duplica o texto).
- **`NotificationKind.PRECHART_ERROR`**: sino de falha permanente na criação automática.
- **Backfill na migração**: agendamentos da IA já existentes e confirmados (CONFIRMED/IN_PROGRESS/COMPLETED/NO_SHOW) ganham pré-prontuário; PENDING/CANCELLED/manuais ficam de fora (mesma regra do núcleo); `ON CONFLICT (appointmentId) DO NOTHING` (idempotente).

### B.2 Núcleo idempotente (`prechart-core`, `prechart-queue`, `prechart-shared`)

- `createPreChartForAppointment` decide pelos dados **PERSISTIDOS** (nunca pela conversa): origem IA, status confirmado de verdade, contato/nome/CPF × exigência do serviço → DRAFT ou PENDING_REVIEW. PENDING/CANCELLED/manual recusam com erro de negócio (o hook simplesmente não era o caso).
- `refreshPreChartMissingFields`: recalcula pendências ao salvar dados; avança DRAFT→PENDING_REVIEW; **REVIEWED nunca regride** (revisão é ato humano).
- `reviewPreChart`: idempotente, grava `reviewedById/At`.
- `prechart-queue` (worker-safe): `jobId = appointmentId` (re-enfileirar nunca duplica), attempts 5 + backoff exponencial 5s, `removeOnComplete/Fail` limitados; `ensurePreChartForConfirmedAppointment` tenta síncrono → falha vai para a fila → fila fora do ar notifica o sino (deduplicada por agendamento).
- `prechart-shared`: módulo SEM importações (browser-safe) — client components importam só daqui, nunca do core (padrão que evitou o bug de bundle do Prisma no client).

### B.3 Hooks de confirmação REAL (`scheduling-core`)

- `bookAppointment` recebe `clientReason/clientObservations` (gravados no agendamento) e, após reserva da IA **CONFIRMADA**, chama `ensurePreChartForConfirmedAppointment` — melhor esforço, falha nunca derruba a reserva.
- `updateAppointmentStatus` PENDING→CONFIRMED: junto do convite de avaliação (que já nascia ali), o mesmo hook cria o pré-prontuário — reserva pendente nunca cria nada.

### B.4 IA (`agent-tools`, `prompt`)

- Tool `book_appointment` ganhou `motivo`, `observacoes`, `cpf` (sanitizer + dispatch):
  - motivo/observações: só o que o cliente disse (texto limitado a 500 chars).
  - **CPF**: entra APENAS quando o serviço exige documento, o contato ainda não tem e o número é **matematicamente válido** (`isValidCpf` — dígitos verificadores, rejeita repetidos). Válido → dígitos em `Contact.document` (nunca máscara). Inválido → **nada é salvo**, a reserva segue e a resposta avisa o LLM (`cpf: "…não é válido…"`). Serviço sem exigência → não armazena (minimização).
  - Nome mais completo informado na conversa atualiza o contato (o curto nunca regride).
- Resposta de sucesso CONFIRMADO inclui `nao_confirme_pre_prontuario: true`.
- **Prompt**: seção PRÉ-PRONTUÁRIO — coletar só o necessário, nunca inventar nem deduzir, pedir CPF só quando o serviço exigir, nunca confirmar a criação (só o sistema sabe), dados ambíguos → a empresa revisa no painel (revisão humana).

### B.5 Painel

- **Lista** (`listAppointments`/calendário/overview): `preChartStatus` por linha — `NONE` (manual/sem confirmação), status real, ou `ERROR` (via notificação `PRECHART_ERROR`). Nova coluna **"Pré-prontuário"** com badges: Aguardando dados (azul) / Aguardando revisão (âmbar) / Revisado (verde) / Erro (vermelho).
- **Detalhe** (painel do agendamento): `PreChartSection` integrada — status, lista de pendências, dados do contato com **CPF mascarado** (`maskCpf`), motivo/observações, "Revisado por {nome} em {data/hora}", edição (nome obrigatório, CPF validado de novo no servidor, nascimento, motivo, observações) e revisão — só para Dono/Admin/Gerente (`canManageTenant`, revalidado na server action); profissional vê somente leitura. Datas coagem string ISO (o detalhe chega por fetch/JSON no client).
- **Sino**: `PRECHART_ERROR` listado junto das demais notificações (título/body/link para a agenda).

### B.6 LGPD e segurança

- CPF vive **só** em `Contact.document` (dígitos; fonte única — nunca duplicado no PreChart nem em outras tabelas); máscara apenas na apresentação; unicidade parcial por tenant; coleta mínima (só quando o serviço exige).
- Anti-IDOR: toda leitura/escrita filtra por `tenantId` da sessão (o formulário não decide escopo); auditoria (`prechart.update`, `prechart.review`) sem conteúdo sensível.
- Nenhum CPF como chave primária ou identificador.

---

## C. Banco de dados (migração)

- **`20261025171721_prechart`** (renomeada da pasta auto e registrada em `_prisma_migrations`): enum + tabela + colunas + FKs + índices, **backfill** dos agendamentos da IA já confirmados e **índice único parcial** de CPF por tenant (comentários na migration.sql).
- `prisma generate` executado (client com os novos modelos).

---

## D. Arquivos principais

| Arquivo | Papel |
|---|---|
| `packages/database/prisma/schema.prisma` | PreChart + campos/relações + enum PRECHART_ERROR |
| `packages/database/prisma/migrations/20261025171721_prechart/migration.sql` | migração + backfill + índice parcial |
| `apps/web/src/lib/agenda/prechart-core.ts` | criação idempotente, pendências, revisão, view |
| `apps/web/src/lib/agenda/prechart-queue.ts` | fila/retry/notificação de erro |
| `apps/web/src/lib/agenda/prechart-shared.ts` | tipos/rótulos browser-safe |
| `apps/web/src/worker/prechart-processor.ts` | processador BullMQ (skip de negócio × throw de infra) |
| `apps/web/src/worker/index.ts` | fila `precharts` registrada (completed/failed/shutdown) |
| `apps/web/src/lib/agenda/scheduling-core.ts` | hooks na reserva e na transição PENDING→CONFIRMED |
| `apps/web/src/lib/ai/agent-tools.ts` | args motivo/observações/CPF + nome completo |
| `apps/web/src/lib/ai/prompt.ts` | regras de IA do pré-prontuário |
| `apps/web/src/lib/agenda/appointments.ts` | `preChartStatus` nas listas + `preChart` no detalhe |
| `apps/web/src/components/painel/agenda/appointment-table.tsx` | coluna de indicador |
| `apps/web/src/components/painel/agenda/appointment-detail-panel.tsx` | integração da seção |
| `apps/web/src/components/painel/agenda/prechart-section.tsx` | UI da seção (badges, pendências, edição, revisão) |
| `apps/web/src/app/actions/prechart.ts` | server actions com auditoria e P2002 honesto |
| `apps/web/src/components/painel/company-setup/company-setup-provider.tsx` | cadência exata de 5 min (timestamp + tempo restante) |
| `tests/e2e/specs/plans.spec.ts` | fecha o modal de configuração após o reload (comportamento novo) |
| `apps/web/src/lib/notifications-core.ts` | tipo do sino admite PRECHART_ERROR |

---

## E. Testes executados

- **Vitest completo: 1.380/1.380 verdes em duas rodadas consecutivas** (unit + integration, Postgres real). Novos: `prechart-core.integration.test.ts` (9 — criação só com confirmação real, DRAFT por CPF pendente, idempotência por chave natural, PENDING/CANCELLED/manual recusados, isolamento de tenant, revisão idempotente sem regressão, avanço DRAFT→PENDING_REVIEW) e 5 novos em `booking-tools.integration.test.ts` (motivo/observações, CPF válido/inválido/minimização, nome completo).
- Uma rodada intermediária apresentou falha transitória no teste de corrida de slot (`agenda-module`), que passou isolado e nas duas rodadas seguintes — o padrão de flake sob carga já registrado antes desta entrega (não relacionado às mudanças: o caminho do teste é origem PANEL, sem o hook novo).
- **Typecheck monorepo: 5/5 · Build de produção: verde · Bundle do worker: verde.**
- **e2e `plans.spec`: 10/10** (inclui o teste que falhava por causa do modal de configuração — agora fecha o modal após o reload e a cadência de 5 min não reabre nas navegações seguintes).
- **e2e completa: 74 passed / 1 skipped / 0 failed (9,4 min, Chrome).** Inclui o `agenda-professional-photo.spec` que havia falhado na rodada anterior morta por pressão de memória do harness — verde nesta rodada (19,6 s × 2,1 min travado), confirmando que era memória, não regressão.

---

## F. Pendências / observações

- Deploy na VPS (65.108.218.52, `/opt/smartatende`) com a migração aplicada em produção — próximo passo após a validação final.
- A validação real de CPF em produção depende de clientes fornecerem o documento; o fluxo automatizado está coberto pelos testes de integração.
