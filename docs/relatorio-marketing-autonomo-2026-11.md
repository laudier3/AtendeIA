# Relatório — FASE 4: Marketing Autônomo (nov/2026)

**Escopo:** refatoração do módulo Campanhas em Marketing Autônomo executado por IA (projeto Service-as-a-Software, fase 4 de 8). Auditoria/plano em `docs/relatorio-auditoria-refatoracao-service-as-software-2026-11.md`; Fase 3 em `docs/relatorio-inteligencia-comercial-2026-11.md`.

## O que foi implementado

### 1. Modelo de dados (migração `20261118155840_add_marketing_autonomous` — 100% aditiva)
- **Enums novos**: `CampaignPlanStatus` (PROPOSED/APPROVED/REJECTED/ARCHIVED), `PlannedCampaignStatus` (DRAFT/SCHEDULED/CANCELLED), `AudienceSegmentOrigin` (MANUAL/AI).
- **Tabelas novas**: `AudienceSegment` (critérios JSON versionados + tamanho snapshot), `AudienceSegmentContact` (membros materializados), `CampaignPlan` (calendário proposto), `PlannedCampaign` (campanha do plano com oferta validada/segmento/data sugerida).
- **Campaign + colunas aditivas**: `objective`, `strategy`, `segmentId`, `aiGeneratedAt`, `aiDecisionId` — e o status **DRAFT ganha vida**: campanha gerada pela IA nasce DRAFT (antes era status morto) e a aprovação materializa destinatários e agenda.
- `NotificationKind.PLAN_PENDING_APPROVAL` (sino do plano proposto).
- Nenhuma coluna/tabela existente alterada.

### 2. Segmentação comportamental (`lib/marketing/criteria.ts`)
- **10 regras determinísticas sobre dados REAIS**: etapa, temperatura, cliente, interesse declarado (perfil de IA E memória determinística), inatividade por última mensagem real, serviço contratado, pediu orçamento (regex em mensagens INBOUND), recorrente (2+ agendamentos), alto valor (pagamentos), recebeu campanha.
- Parser defensivo: regra fora do catálogo (inclusive vinda do LLM) é rejeitada; serviceId precisa ser UUID; valores clamados; cap de 2000 membros.
- Recálculo substitui membros (nunca soma) e atualiza o snapshot de tamanho. O envio SEMPRE re-valida opt-out/janela no pipeline — segmento é público candidato, não autorização.

### 3. Planejador estratégico (`lib/marketing/planner.ts`)
- Base de conhecimento READ-ONLY do tenant (empresa, catálogo ativo com preços REAIS, público, resultados de campanhas anteriores) — a IA nunca inventa preço/desconto/condição.
- Gates SEM LLM: catálogo vazio/sem conversas → "dados insuficientes" honesto; 1 plano/7 dias; máx. 2 pendentes.
- Saída validada: oferta só do catálogo, critérios só do catálogo de regras, mensagem ≤900, máx. 5 campanhas; **a IA pode decidir NÃO enviar** (decisão registrada no feed).
- Persiste plano PROPOSED + campanhas DRAFT + segmentos AI (tamanho calculado na hora) + decisão + sino.

### 4. Programação inteligente (`lib/marketing/scheduling.ts`)
- Histograma de engajamento REAL (mensagens INBOUND por dia/hora em Brasília, 90 dias) → próxima ocorrência da melhor janela, dentro de +5min..+30d.
- Sem histórico → sugestão NEUTRA rotulada como tal (nunca "melhor horário universal").

### 5. Execução pelo pipeline EXISTENTE (`lib/marketing/plan-core.ts`)
- Aprovar plano NÃO envia nada; aprovar CADA campanha: recálculo fresco do segmento → telefones válidos (wa_id com DDI) → opt-out re-checado → `consentedAt` = aprovação explícita do dono sobre o público listado (mesmo contrato LGPD do fluxo manual) → **Campaign SCHEDULED real** → delayed job + sweep (campaign-core: claim, janela 24h, template, pacing, entrega por messageId). Nenhuma segunda integração de WhatsApp.
- Cotas reais reutilizadas: mensal do plano + 5/h por tenant.

### 6. Otimização pós-campanha (`lib/marketing/optimization.ts`)
- Indicadores reais: enviadas/entregues/lidas/falhas/descadastros + respostas em 24h.
- **Atribuição conservadora**: agendamento confirmado e pagamento PAID vinculados ao contato até 7 dias após o envio — nunca afirma venda sem evidência.
- Recomendações por LLM sob demanda (rate-limited), com instrução explícita de honestidade.

### 7. Motor periódico (worker)
- Filas novas: `marketing-sweep` (repeatable 30min) + `marketing` (planejador diário por tenant, jobId idempotente por dia). Nada depende do navegador.

### 8. UI (design system existente)
- Navegação: "Campanhas" → **Marketing Autônomo** (URL `/painel/campanhas` preservada).
- Abas: Campanhas (fluxo manual INTACTO) | **Planejamento da IA** (planos + campanhas com aprovação em 1 clique, mensagem completa, público com critérios e tamanho, data sugerida) | **Segmentos** (critérios transparentes + recalcular).
- Relatório de campanha ganha a seção **Análise da IA** (indicadores + atribuição + recomendações).

## O que foi PRESERVADO (contrato)
Atendimento por IA, conexões WhatsApp, agentes, auth, isolamento, histórico, pipeline de campanhas, fluxo manual de e-mail/WhatsApp — intocados. Rotas antigas intactas; e2e existente atualizado apenas nos nomes de navegação.

## Testes
- **Unit**: `criteria` (8 — parser/descrição), `scheduling` (5 — próxima ocorrência BRT, limites).
- **Integration**: `criteria` (10 — cada regra contra fixtures reais; interseção; recálculo substitui membros), `plan` (9 — gate sem LLM, proposta validada, oferta forjada descartada, decisão de não enviar, aprovação do plano, materialização da campanha com consentimento/opt-out/fila, rejeição, isolamento), `optimization` (4 — indicadores, atribuição conservadora, gate sem dados, recomendações).
- **Security**: `marketing.security` (6 — nenhum caminho novo vaza entre tenants; o payload do LLM do tenant B não contém dados do A).
- **E2E**: `marketing.spec` (abas, planejador honesto sem dados — sem rede, estados vazios reais) + regressão completa.
- **Suíte completa: 1595/1595 vitest verdes** (151 arquivos) + **20/20 e2e** (marketing, commercial, dashboard, email, campaigns) + typecheck do monorepo + bundle do worker.
- Estabilidade: 3 rodadas completas — 1595/1595, 1595/1595, 1594/1595. A única falha foi um deadlock transitório do Postgres no teste de CORRIDA DE SLOT da agenda (módulo pré-existente, não tocado — o teste roda duas transações simultâneas de propósito e, sob saturação total de CPU da suíte inteira, o banco devolve P2034 em vez do conflito de slot; passa 16/16 isolado).
- Bug real capturado pelos testes: a regra de inatividade usava `Conversation.lastMessageAt` (desnormalizado do write path) — corrigida para a última MENSAGEM real.

## Pendências honestas
- **Meta**: envio real continua condicionado a conexão ACTIVE + janela 24h ou template aprovado (pendências do dono já conhecidas). O pipeline existente já trata isso com gates honestos.
- **Atribuição**: `Payment.contactId` segue sem write path de produção — os KPIs mostram zero honesto até o vínculo existir.
- **Segmentos manuais** (criação pelo dono): os segmentos nascem dos planos da IA; um builder manual fica para a próxima fase.
- **Níveis 2/3 de autonomia + kill switch**: FASE 5 (default Assistido — tudo exige aprovação).
- **Lint**: 5 erros pré-existentes do trabalho PWA não commitado (fora do escopo).
