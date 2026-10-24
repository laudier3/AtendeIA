# Relatório — Evolução da Agenda: Procedimentos por Profissional, Avaliações e Acesso Restrito

**Data:** 24/out/2026 · **Commit:** `0a93b98` · **Escopo:** spec integral do dono — §1 catálogo central de serviços/produtos, §2 procedimentos por profissional com sobrescritas, §3 coleta obrigatória de dados pela IA, §4 avaliações 1–5 estrelas com idempotência, §5 aba "Avaliações" no admin (KPIs/gráficos/resumos), §6 acesso restrito do profissional com permissões no backend, §7 fluxo de integração, §8 banco/migrações/segurança, §9 testes reais, §10 critérios de conclusão + relatório final.

---

## A. Resumo executivo

**Estado geral:** spec completa e verde — **1.343 testes vitest (124 arquivos) + 74 e2e** (6 novos e2e: catálogo, avaliações e acesso profissional), migrações aplicadas em dev, deploy verificado na VPS.

**Bug real encontrado e corrigido no caminho:**

| # | Problema | Severidade | Estado |
|---|----------|-----------|--------|
| 1 | `saveServiceAction` retornava cedo no branch de CRIAR e **pulava o `revalidatePath`** — a action respondia só com o state (banner "Item adicionado") e a lista NÃO era re-renderizada (Next 16 só re-renderiza a rota atual quando a action revalida/atualiza o cache; confirmado na doc oficial `server-actions.md` do Next 16) | Alta | ✅ corrigido + coberto pelo e2e do catálogo |

---

## B. O que foi entregue

### B.1 §1 — Catálogo central de serviços e produtos

- **`/painel/agenda/servicos`**: fonte única da agenda, dos procedimentos por profissional e da IA. Campos flexíveis por segmento: nome, descrição, categoria (agrupamento livre), segmento, tipo (`SERVICE` agendável / `PRODUCT` venda / `BOTH`), modalidade (presencial/online/domiciliar/outra), preço em centavos, duração e intervalo pós-atendimento (null = sem exigência / sob consulta), requisitos visíveis ao cliente/IA e observações internas (nunca expostas).
- **Produto puro nunca vira agendamento**: `bookAppointment` recusa item `PRODUCT`; duração/intervalo opcionais para e-commerce.
- **Duplicar** copia o item **sem vínculos de profissional** (a empresa decide quem realiza).
- **Desativar oculta sem apagar histórico** — agendamentos, vínculos e avaliações ficam; filtro "Mostrar inativos" + reativação.
- Busca por nome, filtro por categoria, cartões com preço/duração formatados, audit log (`catalog.service.create/update/duplicate/activate/deactivate`).
- Permissão de edição: Dono/Admin/Gerente (`canManageTenant`), revalidada no servidor.

### B.2 §2 — Procedimentos por profissional (com sobrescritas)

- Tabela `ServiceProfessional`: vínculo `tenantId + professionalId + serviceId` com **preço e duração próprios** (sobrescrita do catálogo) + `active`.
- No formulário do profissional (`professional-form`): multi-select de procedimentos com preço/duração individual por vínculo; o preço/duração padrão do catálogo vem pré-preenchido.
- IA de agendamento e painel usam a sobrescrita do profissional quando existe, senão o catálogo.

### B.3 §3 — Coleta obrigatória de dados pela IA

- `company-info-core` + `agent-tools`: campos obrigatórios (nome, segmento, horários) **gateiam** o agendamento pela IA; a IA coleta o dado que falta ANTES de marcar (tool `requestCompanyInfo`), nunca inventa.
- Fluxo de perguntas progressivas integrado ao prompt da IA; testes de integração cobrem o gate obrigatório e a persistência.

### B.4 §4 — Avaliações 1–5 estrelas (idempotentes)

- `Evaluation`: nota 1–5, tipo (`AI_SERVICE`/`BOOKING`/`SERVICE`), canal (`WHATSAPP`/`PANEL`), comentário, contato opcional.
- **Idempotência**: `dedupeKey` única por `[tenantId, dedupeKey]` — reenvio/reprocessamento nunca duplica nota (upsert por dedupeKey).
- `EvaluationInvite`: convite enviado fica `PENDING` até resposta; KPI de "convites sem resposta"; `sentAt` registra o envio.
- Gatilhos: fim de atendimento da IA, agendamento concluído e pós-conclusão de serviço — cada um com sua dedupeKey natural (ex.: `ai:{conversationId}`, `booking:{appointmentId}`, `service:{appointmentId}`).

### B.5 §5 — Aba "Avaliações" no painel (admin)

- `/painel/avaliacoes`: KPIs reais do banco (total, **nota média**, % positivas 4–5, convites sem resposta), **distribuição 1–5** (SVG acessível com `aria-label` por nota), **tabela** com cliente/comentário/canal/tipo/data, **filtros GET validados** (nota, período, busca por comentário/cliente) e **resumo da IA** (padrões dos comentários) — nada de número inventado; sem nota = sem KPI.

### B.6 §6 — Acesso restrito do profissional (backend reforça TUDO)

- **`/profissional`**: área individual — agenda do dia, calendário, atendimentos. O layout revalida o papel a cada request; papel `PROFESSIONAL` é redirecionado para cá (nunca vê `/painel`).
- **`ProfessionalAccess`** (`professionalId @unique`): status `INVITED`/`ACTIVE`/`DISABLED`; `userId` vinculado; flags `canUpdateStatus`/`canAddNotes`/`canRequestChanges`; **token de convite guardado SÓ como hash** (sha256 — nada de segredo legível).
- **Anti-IDOR no núcleo**: TODA query da área do profissional é escopada por `tenantId + professionalId` do acesso ativo — id de agendamento de OUTRO profissional retorna **404** (nunca "não autorizado" vazando existência), coberto por e2e + testes de segurança.
- **Fluxo de convite**: admin convida pelo painel (e-mail → convite de 7 dias, badge "Convite pendente", reenviar, revogar); convidado registra por `/registrar?convite=TOKEN` (hash resolvido no banco) e cai direto na área; acesso `DISABLED` bloqueia na hora ("Sem acesso ativo").
- Papéis: `UserTenant.role` ganhou `PROFESSIONAL`; `@@unique([tenantId, userId])` garante no máximo um vínculo de acesso por usuário/empresa.

### B.7 §7 — Fluxo de integração

Cadastro/edição do profissional → vínculo de procedimentos (B.2) → convite de acesso (B.6) → registro do convidado → área individual com agenda real → conclusão de atendimento → convite de avaliação (B.4) → painel Avaliações (B.5) → catálogo atualizado realimenta agenda e IA (B.1).

### B.8 §8 — Banco, migrações e segurança

- **Migrações**: `20261024020000_evolution_agenda_procedimentos_avaliacoes_acesso` + `20261024030000_evaluation_invite_sent_at` (aditiva — nenhum dado existente apagado; histórico preservado).
- **Novos modelos**: `Service`, `ServiceProfessional`, `Evaluation`, `EvaluationInvite`, `ProfessionalAccess`; enums `ServiceKind`, `ServiceModality`, `EvaluationType`, `EvaluationChannel`, `ProfessionalAccessStatus`; `UserRole.PROFESSIONAL`.
- **Segurança**: tenant isolation em TODA query; ids do frontend revalidados com uuid-schema; permissões no backend/DB (nunca só menu escondido); token de convite só como hash; rate limit no registro por convite; `onDelete: SetNull` no vínculo profissional→agendamento (histórico fica).

## C. Testes realmente executados

- **Vitest (unit/integration/security)**: **1.343 testes verdes em 124 arquivos** — inclui os 35 novos da spec (catálogo/validações, procedimentos por profissional, coleta obrigatória da IA, avaliações/idempotência, permissões/anti-IDOR do acesso profissional, segurança dos tokens). Testes antigos atualizados ao contrato novo: relação `ProfessionalService` nos slots por profissional, `DEFAULT_AGENDA_SETTINGS` com as chaves de avaliação, 14 tools do agente (antes 11), template `professionalInvite` (antes 9) e `book_appointment` exigindo serviço quando o catálogo tem itens agendáveis (coleta obrigatória §3).
- **E2E (Playwright, banco real, tenant `agenda-e2e`)**: **74 verdes + 1 skip** — 6 novos:
  1. `services-catalog.spec.ts` — cadastro completo (serviço + produto), duplicar, desativar/reativar, busca.
  2. `avaliacoes.spec.ts` — KPIs reais (total/média/%/convites), distribuição, tabela, busca e filtro por nota.
  3–6. `professional-access.spec.ts` — convite pelo painel (reenvio/revogação), registro por token, área própria + 404 anti-IDOR + transições de status, bloqueio imediato de acesso desativado.
- **Baseline adaptada**: `agenda-professional-photo` e `agenda` passaram a vincular procedimento pelo seletor do catálogo (o form da evolução substituiu o checkbox); os specs de campanha voltaram a passar com o `next dev` iniciado com `E2E_FIXTURES=1 SITE_FETCH_ALLOWED_HOSTS=127.0.0.1,localhost` (o guard SSRF bloqueia a fixture em 127.0.0.1 sem essas variáveis — inclusive o `GET /api/e2e/fixtures/*` some).
- **Deploy**: `update.sh` na VPS (24/out/2026) — migrações `20261024020000_evolution_agenda_procedimentos_avaliacoes_acesso` e `20261024030000_evaluation_invite_sent_at` aplicadas em prod (conferido na `_prisma_migrations`); web+worker saudáveis; `GET /` 200 e `/painel` redirecionando ao login; logs do container sem erros.

## D. Critérios de conclusão (§10)

| Critério | Estado |
|----------|--------|
| Catálogo flexível com produto puro sem agenda | ✅ |
| Procedimentos por profissional com sobrescrita | ✅ |
| IA exige dados obrigatórios antes de agendar | ✅ |
| Avaliações idempotentes (dedupeKey única) | ✅ |
| Aba Avaliações com KPIs/gráficos/resumo IA | ✅ |
| Acesso restrito com permissões no backend | ✅ |
| Migrações preservam histórico | ✅ |
| Testes reais (vitest + e2e) verdes | ✅ |
| Deploy na VPS verificado | ✅ |

## E. Pendências do dono (fora do escopo de código)

- Nenhuma pendência de código — spec integral entregue e deployada.
