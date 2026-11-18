# Relatório — FASES 5+6: Integração (Autonomia) e Central de Inteligência (nov/2026)

**Escopo:** motor central de decisões com autonomia controlada (Fase 5) e a Central de Inteligência no painel (Fase 6) do projeto Service-as-a-Software. Fases anteriores: `relatorio-auditoria-refatoracao-service-as-software-2026-11.md`, `relatorio-inteligencia-comercial-2026-11.md`, `relatorio-marketing-autonomo-2026-11.md`.

## Fase 5 — Integração e autonomia com controle

### Modelo de dados (migração `20261118180636_add_autonomy` — aditiva)
- `AutonomyLevel` (ASSISTED/SEMI/AUTONOMOUS) + `AutonomySettings` (1:1 tenant): `enabled`, `maxMessagesPerDay`, `allowedHours` (JSON: início/fim/dias em BRT), `killSwitchAt/Reason`.
- `AiDecision.actor` — quem executou: usuário (decidedById) ou `'autonomy'` (motor).
- Nenhuma coluna/tabela existente alterada.

### Motor (`lib/autonomy/autonomy.ts` — worker-safe)
- **Uma fonte de verdade**: a action de configuração e o motor de execução leem o MESMO `getEffectiveAutonomy` (defaults honestos quando não há linha: ASSISTED, desabilitado).
- **`canAutoExecute`**: autonomia habilitada → sem kill switch → nível ≥ exigido → instante dentro da janela permitida (BRT, inclui janela que cruza a meia-noite) → teto diário não estourado (contagem REAL: follow-ups SENT hoje + destinatários SENT de campanhas geradas por IA hoje).
- **`nextAllowedSlot`**: execução automática NUNCA agenda fora do horário autorizado.

### Comportamento por nível (execução REAL nos módulos existentes)
| Nível | Comercial (follow-ups) | Marketing (planos/campanhas) |
| --- | --- | --- |
| **ASSISTED** (default) | IA propõe DRAFT — dono aprova cada um | IA propõe plano + campanhas DRAFT — dono aprova cada um |
| **SEMI** | igual ao Assistido | aprovar a ESTRATÉGIA (plano) agenda as campanhas automaticamente dentro dos limites |
| **AUTONOMOUS** | sweep propõe E auto-aprova (ator `autonomy`, decisão auditada) | planejador diário propõe E auto-aprova plano + campanhas |

Tudo limitado: teto diário (o que não cabe fica pendente com `TETO_DIARIO` honesto), horário permitido, cota do plano, rate limits — e os gates da Meta/janela 24h/opt-out continuam SEMPRE no pipeline. **Kill switch** (botão "Interromper tudo agora"): efeito imediato no motor; campanhas já agendadas manualmente seguem o fluxo normal de cancelamento.

### UI
- Nova página `/painel/autonomia` (nav "Autonomia"): cards dos 3 níveis, habilitação, teto diário, janela de horário com dias da semana, banner de interrompido e o botão de interrupção geral — tudo auditado (`autonomy.settings_updated`, `autonomy.kill_switch`).

## Fase 6 — Central de Inteligência

- **`lib/intelligence/feed.ts`** (read-only, tenant-scoped): feed de decisões em linguagem natural (AiDecision), contagens de pendências (follow-ups DRAFT, planos PROPOSED, campanhas DRAFT) e resumo de 7 dias — números 100% do banco.
- **`/painel/inteligencia`** (nav "Central de Inteligência"): resumo real (decisões, pendências, acompanhamentos enviados, campanhas criadas), atalhos de aprovação, e o **histórico de decisões** com status, agente (Comercial/Marketing), quem decidiu (dono ou "executado automaticamente pela IA dentro dos limites configurados") e ação "Decidir" nas pendências.
- **Teaser no painel** (`/painel`): pendências + últimas 3 decisões + atalho — o dashboard principal ganhou a atividade real da IA sem poluição.

## O que foi PRESERVADO
Atendimento por IA, conexões WhatsApp, agentes, auth, isolamento, histórico, pipeline de campanhas, fluxos das Fases 3–4 — intocados. Default de TODO tenant continua ASSISTED e desabilitado: nada executa sozinho sem opt-in explícito do dono.

## Testes
- **Unit**: `autonomy` (10 — parser da janela, instante permitido BRT com janela noturna, próximo slot, defaults).
- **Integration**: `autonomy` (11 — todos os gates do canAutoExecute + auto-execução real: sweep AUTONOMOUS aprova com ator do motor; ASSISTED fica DRAFT; SEMI agenda dentro da janela; teto diário deixa DRAFT com TETO_DIARIO; isolamento da configuração).
- **Security**: `intelligence` (3 — feed/pendências/resumo nunca vazam entre tenants).
- **E2E**: `autonomia` (2 — salvar nível/habilitar, kill switch com banner, Central com contagens reais e feed vazio honesto) + regressão completa.
- Suíte completa + typecheck + bundle do worker: ver resultado da rodada final (abaixo).

## Pendências honestas
- Meta/Evolution seguem como pendências externas (envio real condicionado — nada simulado).
- `Payment.contactId` segue sem write path de produção (atribuição mostra zero honesto).
- Segmentos manuais (criação pelo dono) e o aprendizado explícito "de resultados históricos" (recomendações já usam resultados reais; um ciclo de melhoria contínua com histórico por segmento fica para evolução futura).
- Lint: 5 erros pré-existentes do trabalho PWA não commitado (fora do escopo).
