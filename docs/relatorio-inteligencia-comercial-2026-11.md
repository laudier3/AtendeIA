# Relatório — FASE 3: Inteligência Comercial (nov/2026)

**Escopo:** refatoração do módulo Leads em Inteligência Comercial executada por IA (projeto Service-as-a-Software, fase 3 de 8). Auditoria e plano em `docs/relatorio-auditoria-refatoracao-service-as-software-2026-11.md`.

## O que foi implementado

### 1. Modelo de dados (migração `20261118133536_add_commercial_intelligence` — 100% aditiva)
- **Enums novos**: `CommercialTemperature` (HOT/WARM/COLD), `ContactStage` (NEW/QUALIFYING/INTERESTED/NEGOTIATING/CLIENT/INACTIVE/RECOVERABLE/LOST), `FollowUpStatus`, `FollowUpKind`, `FollowUpOrigin`, `AiDecisionStatus`.
- **Tabelas novas**: `ContactQualification` (histórico com sinais/evidências/justificativa — a mais recente vale), `ContactStageEvent` (transições auditáveis do funil), `FollowUp` (acompanhamento: proposta → aprovação → envio → resposta), `AiDecision` (registro de decisão da IA — base do feed da Central de Inteligência na Fase 6).
- **Snapshot em `Contact`**: `commercialStage`, `temperature`, `conversionScore`, `lastQualifiedAt` (leitura barata; fonte de verdade nos events/qualificações).
- `Notification.refId` + kind `FOLLOWUP_PENDING_APPROVAL` (sino deduplicado por proposta).
- Nenhuma coluna/tabela existente alterada.

### 2. Motor de qualificação (`lib/commercial/`)
- **Regras determinísticas autoritativas** (`qualification-rules.ts`, puro/testável): pagamento/agendamento confirmado → CLIENTE (+ conversão automática LEAD→CLIENT, a primeira do sistema); opt-out → FRIO; inatividade → INACTIVE/RECOVERABLE; contato novo com mensagens → QUALIFYING (default suave).
- **Análise por LLM** (`qualification-llm.ts`): temperatura/score/probabilidade/sinais/objeções/urgência com **evidências validadas** (só ids de mensagens realmente coletadas; quotes ≤160 chars; parse defensivo — resposta inválida cai nas regras, nunca entra no banco). Regra autoritativa nunca é sobrescrita pela IA.
- **Orquestração** (`qualification.ts`): histórica (uma linha por execução), snapshot atualizado, `AIUsage` sob o OWNER (mesmo padrão do reply-core), skip econômico no sweep diário.
- **Conversão automática** Lead→Cliente em pagamento/agendamento confirmado E na edição manual do tipo (sincroniza etapa, auditado).

### 3. Acompanhamento (follow-up) com aprovação humana
- **Proposta pela IA** (`follow-up-core.proposeFollowUp`): rascunho DRAFT + `AiDecision` PROPOSED + notificação no sino. Limites reais: 1 ativo por contato, ≥14 dias entre envios, máx. 10 rascunhos pendentes, opt-out bloqueia NA proposta, histórico mínimo de 2 mensagens. Redação nunca inventa preço/desconto/condição.
- **Aprovação** (nível assistido — padrão): gates honestos ANTES de enfileirar (assinatura, conexão ACTIVE, janela 24h sem template) — fora da janela/sem conexão fica APROVADO aguardando com motivo visível; o sweep re-tenta quando a condição reabre.
- **Envio real** (`follow-up-send.ts`): claim atômico APPROVED|SENDING→SENDING; gates re-checados na hora H (fail-closed); opt-out local e nativo da Meta (131050); fallback #131030/131048/131026 entre conexões; telefone wa_id válido; template pré-validado na Meta (mesmo contrato das campanhas); OUTBOUND persistido na conversa com `externalId` (entrega real via webhook); decisão EXECUTED; erro de infra relança (5 tentativas) e esgota em FAILED FALHA_INTERNA; gate de negócio nunca falha o job (WAITING).
- **Ciclo completo**: resposta do cliente pós-envio → REPLIED + re-qualificação automática.
- **Decisões do dono**: Aprovar e enviar / Rejeitar / Cancelar / Tentar novamente — tudo auditado (`commercial.follow_up_*`).

### 4. Motor periódico (worker — nunca depende do navegador)
- Filas novas: `commercial-sweep` (repeatable 15min), `commercial` (qualificação diária por tenant, jobId idempotente por dia), `follow-ups` (envio, jobId = id + remoção de job stale — lição do buraco negro do BullMQ).
- Sweep: fecha respostas de follow-up, expira rascunhos (>7 dias), re-enfileira APROVADOS com condição reaberta, propõe follow-ups para oportunidades (INTERESTED/NEGOTIATING/RECOVERABLE com conversa parada >24h; máx. 3/tenant + 1 rodada/dia), enfileira qualificação diária (regras para todos, IA para os top-8 recentes — custo limitado).

### 5. UI (design system existente, responsiva)
- **Navegação**: "Leads" → **Inteligência Comercial** (URL `/painel/leads` preservada — nada quebra).
- **Lista**: faixa de KPIs REAIS (contatos, quentes/mornos/frios, em acompanhamento, recuperáveis, convertidos + taxa, receita atribuída), filtros por etapa/temperatura/origem/ordenação, badges de temperatura e etapa.
- **Detalhe**: card de qualificação (score, probabilidade quando há dados, interesses, objeções, evidências citadas), card de acompanhamento com decisões em 1 clique, **linha do tempo 360°** (mensagens + agendamentos + pagamentos + follow-ups + qualificações).
- **Aba Acompanhamentos**: propostas pendentes no topo + histórico, estados honestos com motivos traduzidos.

## O que foi PRESERVADO (contrato)
Atendimento por IA, conexões WhatsApp, agentes, auth, isolamento, histórico — intocados. Pipeline de campanhas reutilizado como referência de gates (janela/template/opt-out) mas NÃO alterado. Rotas antigas intactas; e2e existente atualizado apenas no nome do link de navegação.

## Testes
- **Unit**: `qualification-rules` (11), `qualification-llm` (11) — regras e parser defensivo.
- **Integration**: `qualification` (6 — regras autoritativas, IA com evidências validadas, promoção NEW→INTERESTED, persistOnlyOnChange, isolamento), `follow-up` (14 — proposta/limites/opt-out/aprovação com gates/rejeição/retry/ciclo de resposta), `follow-up-send` (10 — envio real com Graph mockado: happy path, janela, 131050, fallback 131030, claim, infra retry), `sweep` (5 — expiração, re-enfileiramento condicionado, propostas limitadas, qualificação diária).
- **Security**: `commercial.security` (7 — tenant A nunca vê/opera dados de B em nenhum caminho novo).
- **E2E**: `commercial.spec` (2 — KPIs reais, badge de etapa, qualificação por regras, erro honesto do follow-up, aba Acompanhamentos, filtros) no tenant dedicado `comercial-e2e`.
- **Suíte completa: 1552/1552 vitest verdes** (145 arquivos) + regressão e2e (dashboard 10/10, campaigns 2/2, commercial 2/2) + typecheck do monorepo + bundle do worker.
- Ajuste de robustez: janela de frame do SSE em `realtime-stream.integration.test.ts` de 2s→5s (o frame chega em ms; a janela só absorve atraso de scheduler sob a suíte inteira em máquina de 4 núcleos — 2 falhas de timing apareciam apenas com a suíte completa, nunca isoladas).

## Pendências honestas
- **Meta**: envio REAL de follow-up continua condicionado a conexão ACTIVE + janela 24h ou template aprovado (pendências do dono já conhecidas: WABA/template). Fora disso o sistema aguarda com motivo visível — nunca simula envio.
- **Receita atribuída**: `Payment.contactId` segue sem write path de produção (zero honesto no KPI até o vínculo existir) — fase 4 conectará com a atribuição de campanhas.
- **Níveis 2/3 de autonomia + kill switch**: FASE 5 (o default é Assistido — toda proposta exige aprovação).
- **Lint**: 5 erros existentes são do trabalho PWA em andamento (não commitado) — fora do escopo desta fase.
