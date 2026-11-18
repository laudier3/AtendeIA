# Refatoração Service-as-a-Software — Auditoria (Fase 1) + Plano Técnico (Fase 2)

**Data:** 18/nov/2026 · **Escopo:** transformar LEADS e CAMPANHAS em Inteligência Comercial e Marketing Autônomo executados por IA, preservando todo o restante do sistema.

---

# PARTE A — AUDITORIA (FASE 1)

## 1. Arquitetura atual (inventário)

### 1.1 Stack e infra
| Camada | Tecnologia | Onde |
| --- | --- | --- |
| Frontend | Next.js **16.4.3** App Router + Turbopack (APIs novas — ver `apps/web/AGENTS.md`), React, Tailwind, `packages/ui` (design system) | `apps/web/` |
| Linguagem | TypeScript 6.0.3 | raiz |
| Banco | PostgreSQL 18 + Prisma **7.10** (`@prisma/adapter-pg`), 48 models, multi-tenant por `tenantId` | `packages/database/prisma/schema.prisma` |
| Filas | BullMQ **5.81 pinado** + Redis | `apps/web/src/worker/` |
| Validação | Zod (`packages/validation`) | — |
| Testes | Vitest 4 (projects: unit/integration/security, integração exige Postgres+Redis reais) + Playwright e2e contra `next start` | `vitest.config.ts`, `tests/e2e/` |
| Produção | VPS 65.108.218.52, docker compose em `/opt/smartatende`, nginx + Cloudflare, worker em bundle ESM separado | `infra/docker/` |

Documentação viva: `docs/architecture.md` (log de decisões), `docs/ai.md` (subsistema de IA).

### 1.2 Frontend — rotas do painel
`/painel` (dashboard), `agenda`, `avaliacoes`, `campanhas`, `configuracoes`, `conversas`, `financeiro`, `ia`, `integracoes`, `leads`, `planos`, `relatorios`, `ajuda`, `anotacoes` (novo, em andamento). Componentes em `apps/web/src/components/painel/` (~60 componentes).

### 1.3 Backend — domínios
`apps/web/src/lib/`: `ai` (agente), `whatsapp` (reply-core, campanhas, Graph, Evolution), `analytics`, `contacts`, `auth`, `billing`, `agenda`, `evaluations`, `feedback`, `notifications-core`, `rate-limit-*`, `subscription`, `tenants`, `pwa` (novo), etc. Server actions em `apps/web/src/app/actions/`.

### 1.4 Worker — filas e agendadores (inventário completo)
`packages/config/src/constants.ts` lista as 8 filas; `worker/index.ts` registra 7 workers + DLQ:

| Fila | Worker | Concorrência | Observação |
| --- | --- | --- | --- |
| `health-ping` | ping | 1 | **repeatable 15s** — prova real do worker |
| `emails` / `emails-dlq` | email | 5 | DLQ na última tentativa |
| `whatsapp-replies` | reply | 5 | jobId = id da mensagem na Meta/Evolution (dedupe) |
| `whatsapp-campaigns` | campaign | 1 | jobId = campaignId; pacing ~300ms por envio |
| `whatsapp-campaign-sweep` | sweep | 1 | **repeatable 60s** — rede de segurança de agendados |
| `evaluations` | evaluation | 5 | janela 24h (Meta) / sem janela (Evolution) |
| `precharts` | prechart | 2 | falha final → Notification `PRECHART_ERROR` |

**Únicos agendamentos recorrentes do servidor:** os 2 repeatables acima. Campanhas futuras usam BullMQ `delay` (≤ ~24,8 dias) + o sweep. **Não existe** cron/calendário/planner. O modal de 5 min é client-only (localStorage); polling do sino é client-side; SSE tem heartbeat 25s no servidor.

### 1.5 Banco de dados
48 models. Relevantes para a refatoração:

- **Contact** (`schema:502-542`): name, phone (`@@unique([tenantId, phone])` — dedupe estrutural), email (deliberadamente não-único), `type` LEAD|CLIENT, `source` WHATSAPP|MANUAL|IMPORT, `notes` (manual), `profile` Json (perfil IA: summary/interests/intent), `preferences` Json (memória determinística regex), `document` (CPF, índice parcial único), birthDate; relações `conversations`, `payments`, `appointments`, `preCharts`, `evaluations`, `campaignRecipients`.
- **Conversation/Message**: status OPEN|UNREAD|RESOLVED|AWAITING_HUMAN|HUMAN_ACTIVE; `Message.externalId @unique` (âncora de idempotência e entrega), `deliveryStatus` monotônico SENT<DELIVERED<READ, FAILED terminal.
- **Campaign** (`1629-1659`): channel EMAIL|WHATSAPP, status DRAFT|SENT|SCHEDULED|SENDING|CANCELLED|FAILED, `scheduledAt` (UTC), templateName/Language, snapshot de oferta. **`DRAFT` nunca é criado por nenhum caminho de código** (status morto).
- **CampaignRecipient** (`1664-1685`): consentimento por linha (`consentedAt`), `phone` snapshot, status PENDING|SENT|FAILED|OPTED_OUT, `error` com códigos traduzidos, `messageId` (wamid — permite rebaixar SENT→FAILED `ENTREGA_FALHOU` quando a Meta reporta falha real).
- **MarketingOptOut** (`1690-1702`): `@@unique([tenantId, emailHash])` e `[tenantId, phoneHash]` — opt-out por controlador (tenant), nunca global.
- **Payment**: `contactId` opcional existe, mas **nenhum write path de produção cria pagamento com contactId** (só o seed demo). Receita por contato hoje não é coletada.
- **AIAgent/AgentCommand/AgentKnowledgeItem/FaqItem/Service/ProfessionalService/AvailabilityWindow/Appointment/PreChart/CompanyConfig** — base de dados de negócio da IA (detalhes na seção 5).
- **AuditLog**: action/userId/tenantId/ip/metadata mínimo sem PII.

### 1.6 IA
`runAgentTurn` (`lib/ai/agent-core.ts`) é o orquestrador único (WhatsApp + chat do painel): system prompt → LLM (DeepSeek default, OpenAI via `AI_PROVIDER`) → **loop de tools (máx 3 rodadas, 4 tools/rodada)** → resposta; falha de provider → fallback rule-based honesto (`degraded`). **14 tools** com dados reais e escopo `tenantId` fechado: `get_services`, `get_eligible_professionals`, `get_faq`, `get_working_hours`, `get_business_info`, `get_available_slots`, `list_professionals`, `book_appointment`, `get_upcoming_appointments`, `get_appointment_details`, `cancel_appointment`, `reschedule_appointment`, `request_evaluation`, `save_evaluation_comment`. Auditoria mínima por tool (`ai.tool.executed`, só `{tool}` — sem PII). `AIUsage` conta tokens; WhatsApp conta sob o OWNER do tenant. Rate limits: chat 60/10min por usuário; WhatsApp 30/10min por canal (comandos/handoff passam antes). Prompt com regras anti-alucinação ("só cite preço/serviço após chamar a tool") e anti-injection; dados da empresa injetados como DADO, nunca instrução.

### 1.7 WhatsApp
- **Meta Cloud API v23.0** (env-overridable): fetch puro, token AES-256-GCM, webhook com assinatura HMAC timing-safe, idempotência por `externalId`.
- **Evolution API** (canal QR/Baileys): só para **replies conversacionais** — campanhas usam exclusivamente o caminho oficial da Meta.
- Pipeline de resposta (`reply-core.ts`): gates → opt-out keyword (antes de tudo, política Meta) → skip AWAITING_HUMAN/HUMAN_ACTIVE → dedupe `hasOutboundAfter` → rating → handoff keyword → comandos → rate limit → memória regex → IA com tools → envio + persistência. Nada relança após envio.

## 2. Módulo LEADS — estado real

### 2.1 O que existe e funciona
| Recurso | Evidência |
| --- | --- |
| Lista com filtro tipo (ALL/LEAD/CLIENT), busca nome/telefone/e-mail, paginação 20/pág, export CSV | `app/painel/leads/page.tsx`, `lib/contacts.ts:100-161` |
| Detalhe do contato: dados, edição (nome/telefone/e-mail/tipo/notas ≤2000), perfil IA, últimas 10 conversas | `app/painel/leads/[id]/page.tsx`, `contacts.ts:187-212` |
| Criação manual (com audit `contact.created`, P2002 → "já existe") | `actions/contacts.ts:86-126` |
| Import CSV (≤5MB/1000 linhas, cabeçalhos com alias, relatório por linha, dedupe por telefone, idempotente) e PDF (heurística) | `actions/contacts.ts:281-445` |
| Export CSV com proteção contra formula injection | `lib/contacts-csv.ts` |
| Captura automática no WhatsApp: `upsertContactByPhone` (upsert por `tenantId_phone`, update no-op preserva nome) | `lib/whatsapp/conversation-core.ts:13-25` |
| Perfil IA sob demanda (botão, 3/15min por contato, últimas 40 msgs INBOUND, `Contact.profile`) | `contacts.ts:224-300`, `generate-profile-button.tsx` |
| Seleção multi-contato → "Criar campanha" (≤500, via `?contatos=`) | `components/painel/leads/contact-selection.tsx` |
| Auditoria: contact.created/updated/profile_generated/import_csv/import_pdf | `actions/contacts.ts` |

### 2.2 O que NÃO existe (gaps com evidência)
1. **Temperatura/score/qualificação** — nenhum campo, enum, tabela ou código. O único "temperature" no código de leads é o parâmetro de amostragem do LLM (`contacts.ts:267`).
2. **Etapa comercial/funil** — só o binário LEAD|CLIENT, setado apenas manualmente; **nenhuma conversão automática** Lead→Cliente quando há pagamento/agendamento.
3. **Follow-up** — zero referências em leads (modelo, ação, UI).
4. **Tags/segmentos de contato** — não existem; `segment` no schema é o segmento do NEGÓCIO do tenant.
5. **Dedupe avançado** — só phone-único no insert; sem merge de duplicatas, sem dedupe por e-mail (deliberadamente não-único).
6. **Histórico de compras no CRM** — relação `Payment.contactId` existe mas é morta em produção (só seed); o detalhe do contato nunca consulta pagamentos; agendamentos do contato também não aparecem.
7. **Exclusão de contato** — não existe action/rota.
8. **Filtros** — só tipo+texto; sem origem/status/data; ordenação fixa `createdAt desc`; sem operações em massa além da seleção de campanha.
9. **Linha do tempo 360°** — só lista de 10 conversas; `preferences` (memória determinística) existe mas é invisível no painel.
10. **Testes** — só `escapeCsvCell` e `contact-memory`; lista/detalhe/export/actions sem testes dedicados; nenhum e2e de `painel/leads`.

## 3. Módulo CAMPANHAS — estado real

### 3.1 O que existe e funciona (pipeline maduro — preservar 100%)
| Recurso | Evidência |
| --- | --- |
| Fluxo: Leads → seleção (≤500) → oferta da biblioteca → texto ≤900 (emoji + preview de link) → template Meta opcional → agendamento BRT (+5min..+30d) → consentimento LGPD → agendado | `whatsapp-campaign-form.tsx`, `campaigns-server.ts:210-341` |
| Cotas e limites: 5/h por tenant + `plan.limits.campaignsPerMonth` (Starter 1/Pro 5/Business 20) contada no mês, falha-fechada | `campaigns-server.ts:179-202`, `rate-limit-service.ts:218` |
| Opt-out filtrado ANTES de criar linhas; re-checado no envio; keyword PARE/SAIR/STOP antes de qualquer gate; código 131050 da Meta registra opt-out automático | `campaigns-server.ts:245-259`, `marketing-opt-out.ts`, `campaign-core.ts:443-463` |
| Claim atômico SCHEDULED|SENDING→SENDING (mata corrida job×sweep), checkpoint por destinatário PENDING, loop sequencial com pacing | `campaign-core.ts:178-243,345` |
| **Validação fail-closed de template no envio** (APPROVED + MARKETING + nome/idioma exatos + 1 componente BODY com 1 parâmetro) com tolerância por conexão | `campaign-core.ts:283-338`, `template-validation.ts` |
| Janela 24h da Meta quando não há template; FORA_DA_JANELA_24H por destinatário | `campaign-core.ts:107-130,373` |
| Códigos por destinatário: TELEFONE_INVALIDO, SEM_CONSENTIMENTO, OPTED_OUT, WABA_INVALIDO, TEMPLATE_INVALIDO…; fallback entre conexões para 131030/131026/…; erro sistêmico relança para retry BullMQ (5 tentativas, backoff) | `campaign-core.ts:352-455` |
| Entrega REAL: `messageId` (wamid) → webhook `statuses` rebaixa SENT→FAILED `ENTREGA_FALHOU` | `status-core.ts:47`, `CampaignRecipient.messageId` |
| Sweep 60s re-enfileira agendados sem job vivo (fix do buraco negro de dedupe do BullMQ: remove job stale antes de re-enfileirar) | `campaign-sweep-core.ts`, `worker/index.ts:184-193` |
| Relatório por destinatário com códigos traduzidos; retry (FAILED→SCHEDULED, sem tocar SENT/OPTED_OUT, remove job stale); cancelar só enquanto SCHEDULED; editar só SCHEDULED | `campaigns-server.ts:483-699` |
| Testes: campaign-core (27), campaigns-server security (13), retry (7), update (9), sweep (4), message (15), template-validation (13), status-core (6+11), opt-out via reply-core, e2e `campaigns.spec.ts` | `lib/whatsapp/*.test.ts` |

### 3.2 O que NÃO existe (gaps)
1. **Segmentação comportamental** — público = checkboxes manuais (≤500) ou e-mails digitados. Nenhum segment/query-builder; `profile`/`preferences` do contato nunca alimentam público de campanha.
2. **Planejador/calendário** — campanha única, data única; sem sequências, sem calendário estratégico; único mecanismo recorrente é o sweep de segurança.
3. **Escolha inteligente de horário** — picker manual de 30min; `Message.createdAt` (dados reais de engajamento) só é usado para a janela 24h.
4. **Análise pós-campanha/atribuição** — relatório é contagem + status por destinatário; sem cliques, conversões, respostas/engajamento, receita atribuída (Payment/Appointment existem e poderiam ancorar).
5. **Orçamento/autonomia** — só cota do plano e 5/h; sem nível de autonomia, sem aprovação, sem cap de gasto por campanha, sem kill switch.
6. **Pausa em voo** — cancelamento só em SCHEDULED (documentado como decisão de design em `campaign-core.ts:521-522`); sem circuit breaker.
7. **Zero IA no caminho de campanhas** — nenhuma chamada de LLM em campaign-core/campaigns-server/graph (copiar, mirar, horário: tudo manual).
8. **Templates Meta** — o usuário digita o nome; nada cria/aprova template via API.
9. **Evolution não envia campanhas** — só replies conversacionais.
10. `CampaignStatus.DRAFT` é status morto (nenhum caminho cria).

## 4. Camada de IA e infra de decisão — estado real

### 4.1 O que existe
- Agente único com tools de dados reais; gates de assinatura; rate limits; fallback honesto; AIUsage; auditoria de tool/handoff/resposta.
- Únicos controles "autonomia" hoje: `AgendaSettings` booleanos (`requireClientConfirmation`, `aiCanCancel`, `aiCanReschedule`, `aiAutoAssignProfessional`) + review humano do `PreChart` (DRAFT/PENDING_REVIEW/REVIEWED). A IA age **autonomamente dentro da conversa** (agenda sob regras), sem fila de aprovação.
- Notificações: sino (conversas não lidas + `Notification`), SSE pub/sub por tenant (`realtime:tenant:{id}`), eventos `message|status|notification`.
- Isolamento: `requireTenantSession`/`canManageTenant` em todas as páginas/actions; anti-IDOR por `{id, tenantId}`; convites hash-only; opt-out hash-only por tenant.
- Auditoria de ações da IA existe no nível de tool/resposta/handoff — mas **não existe registro de DECISÃO** ("IA propôs X → aprovado por Y → executou Z → resultado R").

### 4.2 O que falta para o agente comercial/marketing
1. **Registro de decisões da IA** (proposta/approval/execução/resultado) — não existe nada persistido; o PreChart REVIEWED é o único precedente de "humano revisa dado gerado por IA".
2. **Níveis de autonomia** (Assistido/Semiautomático/Autônomo) com limites configuráveis — não existem.
3. **Kill switch global** ("interromper todas as automações") — não existe.
4. **Scheduler de negócio** — além dos 2 repeatables técnicos, não há motor periódico (qualificação diária, planner semanal etc.).
5. **Base de conhecimento comercial por empresa** — os dados existem (CompanyConfig, Service, FAQ, pagamentos, campanhas passadas) mas nenhum agregador os une para um agente de marketing.

## 5. O que PRESERVAR (obrigatório) e o que CORRIGIR

**Preservar integralmente** (contrato do projeto):
1. Atendimento por IA no WhatsApp (reply-core, agent-core, tools, comandos, handoff, memória, fallback).
2. Conexões WhatsApp (Meta OAuth/1-clique + Evolution QR) e roteamento de número.
3. Configuração de agentes (`/painel/ia`, AIAgent/AgentCommand/AgentKnowledgeItem, CompanyConfig como fonte única).
4. Autenticação (sessões em banco, Argon2id, Google OAuth) e RBAC (UserRole/GlobalRole).
5. Isolamento multi-tenant (padrões anti-IDOR, opt-out por tenant, hash-only).
6. Histórico de conversas (soft delete, edição de OUTBOUND, entrega por externalId).
7. Integrações: Stripe (billing/afiliados), Resend (e-mail), Meta (Cloud API v23.0), Evolution.
8. Pipeline de campanhas existente (claim, gates, template, janela 24h, opt-out, pacing, messageId, sweep) — a execução autônoma DEVE passar por ele.
9. Testes atuais verdes (1415 vitest + e2e 81 na última contagem de 03/nov).

**Corrigir durante a refatoração** (dívidas reais detectadas):
- `CampaignStatus.DRAFT` morto — decidir uso real (rascunho de campanha gerada por IA ainda não aprovada) ou remover.
- `Payment.contactId` sem write path de produção — necessário para "vendas/receita atribuídas"; ligar o vínculo onde vendas existem (ou registrar atribuição conservadora).
- Conversão automática Lead→Cliente inexistente (virar CLIENTE com pagamento/agendamento confirmado).
- Cobertura de testes de leads (lista/detalhe/actions) — adicionar junto com o módulo novo.

## 6. Working tree (trabalho em andamento — não perturbar)

- **Integração PWA** (em andamento, não commitada): `public/sw.js`, `manifest.ts`, `components/pwa/`, `lib/pwa/`, `app/pwa/`, `app/anotacoes/`, `infra/edge-side-panel/`, e2e `pwa.spec.ts`.
- **Feedback**: idempotency key (rota, core, testes) + migração `20261111120000_feedback_idempotency_key` **ainda não aplicada**.
- Estratégia: estabilizar/commitar o PWA em commit próprio antes de a FASE 3 tocar rotas do painel.

## 7. Pendências externas (estrutura pronta, configuração do dono pendente)

| Pendência | Impacto na refatoração |
| --- | --- |
| Credenciais Meta reais + reconexão do número (WABA) | Envio real de campanhas/follow-ups continua bloqueado no gate `WABA_INVALIDO` até reconectar — nada será simulado |
| Aprovação real de template na Meta | Follow-up/campanha fora da janela 24h exige template aprovado; sem ele o motor usa janela 24h (como hoje) |
| `EVOLUTION_API_URL/KEY` | Canal QR (Baileys) — replies; campanhas seguem só na Cloud API |
| URL do webhook Stripe no Dashboard (pendência de 07/out) | Não afeta esta refatoração |
| Graph v23.0 → v26.0 | Upgrade recomendado na auditoria anterior (E6) — fora do escopo, manter v23 default |

---

# PARTE B — PLANO TÉCNICO (FASE 2)

## 8. Decisões de arquitetura

1. **Rotas estáveis**: manter `/painel/leads` e `/painel/campanhas` como rotas canônicas; renomear labels/nav para "Inteligência Comercial" e "Marketing Autônomo" (nenhum link, e2e ou fluxo quebra). Novas telas entram como abas/sub-rotas dentro dessas rotas.
2. **Tudo aditivo**: nenhuma coluna existente é alterada/removida; novas tabelas com `tenantId` obrigatório + índices; migração segura compatível com dados de produção.
3. **Inteligência ≠ execução**: o LLM propõe (campanha, follow-up, mensagem, horário); a execução passa SEMPRE por serviços controlados (o pipeline de campanhas existente, o caminho de envio existente) com validações, cotas, opt-out, idempotência e auditoria. O LLM nunca escreve direto no banco além de tabelas de proposta/rascunho.
4. **Autonomia com default Assistido**: novos tenants nascem no NÍVEL 1 (IA analisa e recomenda; o usuário aprova cada ação). Níveis 2 e 3 são opt-in com limites configuráveis (horários permitidos, frequência máxima, mensagens/dia) + **kill switch global** ("interromper todas as automações") com efeito imediato nas filas.
5. **Anti-alucinação estrita**: ofertas, preços, descontos e características só vêm de `Service`/`CompanyConfig`/`FaqItem`/dados confirmados. Sem dado → a IA pede o dado (ou não envia). Campanhas geradas por IA carregam sempre `aiGeneratedAt` + rastreamento da proposta.
6. **Política Meta acima da autonomia**: mesmo no Nível 3, todo envio comercial respeita opt-out, janela 24h OU template aprovado, cota do plano e rate limits — autonomia não viola a plataforma.
7. **Idempotência e concorrência**: filas novas seguem os padrões provados do projeto (jobId determinístico, claim atômico `updateMany` condicionado, remoção de job stale antes de re-enfileirar — lição do buraco negro do BullMQ).
8. **Atribuição conservadora**: "resposta recebida em até Xh após envio" = conversa iniciada; "venda/receita atribuída" só com evidência real (Payment/Appointment vinculado ao contato). Nunca afirmar venda sem evidência.

## 9. Modelo de dados proposto (novas tabelas — aditivas)

| Tabela | Propósito |
| --- | --- |
| `ContactQualification` | Histórico de qualificações: sinais (intenção, necessidade, interesses, objeções, urgência), `temperature` (QUENTE/MORNO/FRIO), `score` 0–100, probabilidade estimada, **evidências** (ids de mensagens/conversas), justificativa, modelo usado, `createdAt`. Nunca apaga — só acrescenta (a mais recente vale). |
| `ContactStageEvent` + snapshot em `Contact` | Etapas do funil (`NOVO`, `EM_QUALIFICACAO`, `INTERESSADO`, `EM_NEGOCIACAO`, `CLIENTE`, `INATIVO`, `RECUPERAVEL`, `PERDIDO`) com transições auditáveis; snapshot (`commercialStage`, `temperature`, `score`, `lastQualifiedAt`) no Contact para listas baratas — mesmo padrão do `lastMessagePreview` (fonte de verdade nos events, snapshot desnormalizado). |
| `FollowUp` | Acompanhamento: tipo (REENGAJAMENTO/RECUPERACAO/POS_VENDA/RELEMBRETE), estratégia, mensagem preparada, status (DRAFT→APPROVED→SCHEDULED→SENT→REPLIED/CLOSED/CANCELLED), janela, `campaignId?`/`messageId?`, resposta analisada, próximo passo. |
| `AudienceSegment` + `AudienceSegmentContact` | Segmentos por critérios JSON versionados (ex.: "comprou X", "inativo ≥ N dias", "pediu orçamento", "alto valor", "interagiu com campanha"); recálculo com cap; consentimento sempre re-verificado no envio. |
| `CampaignPlan` + `PlannedCampaign` | Calendário estratégico: objetivo, estratégia, período, status (DRAFT/PROPOSED/APPROVED/EXECUTED/ARCHIVED), itens vinculados à `Campaign` real quando executados. |
| Colunas aditivas em `Campaign` | `objective?`, `strategy?`, `segmentId?`, `aiGeneratedAt?`, `aiDecisionId?` — nullable, sem tocar no pipeline atual. |
| `AutonomySettings` (1:1 tenant) | `level` (ASSISTED/SEMI/AUTONOMOUS), `enabled`, `allowedHours` (JSON), `maxMessagesPerDay`, `killSwitchAt`/motivo. |
| `AiDecisionLog` | Registro de decisão: agente (COMMERCIAL/MARKETING), tipo, proposta (resumo mínimo, sem PII), status (PROPOSED/APPROVED/REJECTED/EXECUTED/FAILED/EXPIRED), quem decidiu, referência de execução (campaignId/followUpId), resultado. Fonte do feed "Central de Inteligência" e do histórico de decisões. |

## 10. Fases 3–8

### FASE 3 — INTELIGÊNCIA COMERCIAL (refatoração de Leads)
1. **Migração**: tabelas de qualificação/etapa/follow-up/segmento + snapshot em Contact + enum de temperatura/etapa.
2. **Central de contatos**: lista atual ganha filtros por temperatura/etapa/origem/status, ordenação, badges de temperatura e etapa, linha do tempo 360° no detalhe (conversas + agendamentos + pagamentos + follow-ups), conversão automática LEAD→CLIENTE em pagamento/agendamento confirmado (com event).
3. **Qualificação inteligente**: motor híbrido — regras determinísticas para sinais óbvios (opt-out → FRIO; comprou → CLIENTE; X dias sem contato → RECUPERAVEL) + análise LLM das conversas reais (com evidências citadas) para o resto; job periódico por tenant (nova fila + repeatable), com skip quando nada mudou, limite de contatos/dia por plano e `AIUsage` contabilizado. Saída sempre com justificativa baseada em mensagens reais.
4. **Acompanhamento (follow-up)**: serviço identifica conversas sem conclusão e oportunidades sem acompanhamento → prepara mensagem contextualizada → valida consentimento/opt-out/janela/template → enfileira no caminho REAL de envio → analisa a resposta → atualiza etapa. Frequência máxima configurável; pedidos de parada (opt-out) encerram o follow-up na hora.
5. **Recuperação**: casos "perguntou preço e sumiu", "negociou e parou", "comprava e parou" → proposta de abordagem personalizada aprovável.
6. **Painel**: KPIs reais (total, novos, quentes, em acompanhamento, recuperáveis, follow-ups programados, convertidos, taxa, vendas/receita atribuídas) com filtros por período/origem/status/temperatura.
7. **Testes**: unit (regras, transições, snapshots), integration (qualificação com dados reais de fixture, follow-up ponta-a-ponta com fila, isolamento tenant), security (anti-IDOR em follow-up/decisões), e2e do fluxo principal.

### FASE 4 — MARKETING AUTÔNOMO (refatoração de Campanhas)
1. **Base de conhecimento comercial** por tenant: agregador read-only (CompanyConfig + Service + FAQ + histórico de compras/agendamentos + resultados de campanhas) alimentando o planejador — só dados confirmados.
2. **Planejador**: analisa perfil dos clientes, frequência, produtos mais procurados, inativos, sazonalidade/datas comemorativas e resultados anteriores → calendário de PROPOSTAS (objetivo, estratégia, público, critérios, oferta validada, mensagem, CTA, data/hora sugerida, destinatários estimados). Pode decidir NÃO enviar (e justifica).
3. **Criação automática**: rascunhos de campanha aprováveis (Nível 1) ou programados (Níveis 2/3) com mensagens naturais anti-spam, sempre ancoradas em oferta real.
4. **Segmentação inteligente**: critérios comportamentais sobre dados reais + segmentos descobertos pela IA (propostos, não aplicados sem aprovação).
5. **Programação**: heurística honesta baseada no engajamento REAL do tenant (dia/hora de `Message.createdAt`) + horários permitidos + limites Meta — nunca "melhor horário universal".
6. **Execução**: campanhas geradas pela IA passam pelo MESMO pipeline (claim/gates/template/janela/opt-out/pacing/messageId/sweep) — nenhuma segunda integração.
7. **Otimização**: análise pós-campanha (enviadas/entregues/falhas/respostas/conversas iniciadas/descadastros) + atribuição conservadora + recomendações para campanhas futuras; relatório honesto sobre o que é evidência e o que é estimativa.
8. **Testes**: geração (saída validada contra schema + anti-invenção de preço), segmentação (critérios sobre fixtures reais), programação (janelas), execução (reuso do pipeline), otimização (atribuição).

### FASE 5 — INTEGRAÇÃO (motor central + autonomia + WhatsApp)
1. **Motor central de decisões**: `AiDecisionLog` + serviços de execução; separação estrita inteligência/execução; auditoria de cada decisão (proposta → aprovação → execução → resultado).
2. **Níveis de autonomia** com gates em cada ação + kill switch global (pausa automações na hora, efeito nas filas) + limites (frequência, horários, mensagens/dia).
3. **Integração com o WhatsApp existente** (Meta Cloud API + pipeline de campanhas + reply-core) — sem segunda integração.
4. **Testes**: gates por nível, kill switch, decisões auditadas, isolamento tenant, idempotência de execução.

### FASE 6 — DASHBOARD / CENTRAL DE INTELIGÊNCIA
1. Painel principal estendido: resumo das atividades da IA, oportunidades, campanhas em execução/próximas, contatos que precisam de atenção, resultados, recomendações.
2. **Central de Inteligência**: feed em linguagem natural (o que identificou, recomenda, está executando, concluiu, resultados, o que aguarda aprovação) gerado de `AiDecisionLog` + notificações reais; aprovações com 1 clique; histórico de execução.
3. UX: design system existente, limpo, responsivo, sem poluição; sem números fictícios.

### FASE 7 — TESTES (checklist do projeto §12)
Atendimento por IA intacto · conexão WhatsApp · criação de contatos · qualificação · acompanhamento automático · segmentação · criação de campanhas · agendamento · envio real em ambiente controlado · interrupção de campanhas · falhas/retentativas · isolamento entre empresas · permissões · duplicidade de mensagens · indicadores/relatórios. Suíte completa atual + novas deve ficar verde; e2e dos fluxos críticos.

### FASE 8 — ENTREGA
Relatório final (o que foi implementado, o que foi preservado, o que depende de configuração externa, testes aprovados) + deploy na VPS conforme procedimento padrão (`git pull` + `compose up -d --build web worker migrate` + recreate nginx).

## 11. Riscos e limitações honestas

- **Custo de LLM**: qualificação/análise periódica escala com o nº de contatos → limites por plano, jobs por tenant, skip incremental, `AIUsage` visível. Se o limite estourar, a análise é adiada (nunca inventada).
- **Meta**: envio real continua condicionado a credenciais/templates reais (pendência do dono) — a estrutura fica pronta e testável com fixtures, e o gate real permanece honesto (`WABA_INVALIDO`).
- **Follow-up fora da janela 24h sem template**: o motor prioriza contatos com inbound recente e sinaliza claramente quando falta template aprovado (mesma regra de hoje).
- **Working tree PWA**: estabilizar em commit próprio antes da FASE 3.
- **Nomes/labels**: renomear módulos na nav exige ajustar textos de testes e2e que referenciam "Leads"/"Campanhas" — feito junto da fase correspondente.
