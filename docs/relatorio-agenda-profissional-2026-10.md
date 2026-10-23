# Relatório — Módulo Profissional de Agendamentos com IA

**Data:** 23/out/2026 · **Commits:** `42ac311` + `19259f5` · **Escopo:** implementação completa do módulo de agenda profissional (spec integral do dono): painel com 6 subabas, ferramentas reais de agenda para a IA, agendamento seguro (concorrência/idempotência/fuso) e deploy na VPS.

---

## A. Resumo executivo

**Estado geral:** módulo entregue por inteiro — painel e IA compartilham a MESMA agenda, com revalidação atômica na hora do agendamento e testes cobrindo os cenários exigidos pela spec (corrida simultânea, bloqueios, cancelamento suave, gates da IA, isolamento entre tenants). **1.282 testes vitest (118 arquivos) + 63 e2e verdes**, typecheck e lint limpos, migração aplicada em produção.

**Bugs reais encontrados e corrigidos no caminho:**

| # | Problema | Severidade | Estado |
|---|----------|-----------|--------|
| 1 | 4 das 6 páginas da Agenda davam **500 no build dev** (`ENOENT build-manifest.json`): componentes cliente importavam helpers de data de `scheduling-core`, arrastando prisma + pub/sub para o bundle do navegador | Alta (build) | ✅ Corrigido (`lib/agenda/date-time.ts`) |
| 2 | Upsert de `AgendaSettings` em **primeiro uso simultâneo** estourava P2002 (corrida real de produção) | Alta (concorrência) | ✅ Corrigido (retry no P2002) |
| 3 | Cadastro de profissional falhava **em silêncio**: `email: ''` reprovava no Zod e o formulário só renderizava erro de `name` | Média (UX) | ✅ Corrigido |
| 4 | Re-selecionar o profissional que o vínculo hora→funcionário já autopreencheu **apagava o horário escolhido** no formulário do calendário | Média (UX) | ✅ Corrigido |
| 5 | E2E: prompt de segurança do Next (dev) injeta DOM ("Agent prompt"/"Copy prompt") que colide com `getByText('Pro')`; spec mobile apontava para a UI antiga (seção removida) | Baixa (testes) | ✅ Corrigido |

---

## B. O que foi entregue

### B.1 Painel — área "Agenda" (6 subabas)

| Subaba | Entrega |
|--------|---------|
| **Visão geral** | Indicadores REAIS (hoje, semana, mês, pendentes, taxa de comparecimento) com filtros por período/profissional/serviço/status; mini-gráfico dos próximos 7 dias; ações rápidas (`?novo=1` abre o formulário do calendário) |
| **Calendário de atendimentos** | Visões dia/semana/mês/lista; cores por status com legenda acessível; clique → painel de detalhe com histórico completo e ações (status/remarcar/cancelar); criação manual |
| **Disponibilidade e horários** | Janelas por profissional (várias por dia), pausas, bloqueios/feriados com motivo, copiar dia, prévia de livres/ocupados antes de salvar |
| **Profissionais** | CRUD completo (nome, foto, cargo, especialidade, telefone, e-mail, serviços, duração padrão, intervalo, observações internas, ativo/inativo) — desativar pausa novos agendamentos SEM apagar histórico |
| **Agendamentos** | Tabela com busca/filtro/ordenação/paginação; status Pendente/Confirmado/Em andamento/Concluído/Cancelado/Não compareceu; origem IA/Painel/Integração; detalhe com histórico de alterações |
| **Configurações da agenda** | Timezone (Brasília fixa), duração/intervalo padrão, antecedência mínima, janela máxima de agendamento, políticas de cancelamento/remarcação, confirmação do cliente, permissões da IA, mensagens — regras globais com override por profissional/serviço |

### B.2 IA — ferramentas reais de agenda (agent tools)

- `listProfessionals`, `listServices`, `getAvailability` (por data, com grade/pausas/bloqueios), `getAvailableSlots`, `bookAppointment`, `rescheduleAppointment`, `cancelAppointment` — todas operando no banco real.
- **Revalidação imediata antes de agendar** (nunca usa slot de cache), **sem horário no passado**, **fuso correto** (container roda em UTC; tudo em datas civis `YYYY-MM-DD` + minutos desde meia-noite, Brasil).
- **Gates da IA** nas configurações: cancelar/remarcar podem ser bloqueados ("a empresa não permite…") e a IA respeita.
- **Concorrência:** transação serializável com retry (P2034) + índices únicos parciais — de dois pedidos simultâneos pelo mesmo horário, **exatamente um vence**; o outro recebe "esse horário acabou de ser ocupado". Cancelamento é **suave** (linha preservada com histórico; slot liberado pelo índice parcial).

### B.3 Migração

`20261023211819_20261023090000_agenda_pro_module`: enums `AppointmentStatus`/`AppointmentOrigin`/`AppointmentHistoryKind`, tabelas `TenantBlock`, `AppointmentHistory`, `AgendaSettings`, colunas novas em `Appointment`/`Professional`, e os índices únicos **parciais** anti double-booking (`WHERE status <> 'CANCELLED'`). Aplicada em produção sem perda (produção tinha 0 agendamentos).

---

## C. Verificação (evidências)

- **vitest:** 1.282 testes em 118 arquivos — verdes (inclui `agenda-module.integration.test.ts` com 16 casos: corrida `Promise.all` com exatamente um vencedor, cancelamento suave com histórico, bloqueio de dia inteiro zera horários, gates da IA, duração de 60 min bloqueia dois slots de 30, IDOR, paginação/busca).
- **e2e:** 63 passando + 1 pulado. O spec da agenda prova o fluxo completo do painel contra o banco real: cadastro de profissional → grade própria → bloqueio de dia inteiro impede o agendamento (select fica "Nenhum horário livre") → remoção do bloqueio → agendamento manual pelo calendário → aparece na tabela → cancelamento com histórico ("Cancelado" na linha) → desativar/reativar.
- **typecheck + lint:** limpos.

## D. Deploy na VPS

- Código no GitHub (`42ac311` + `19259f5`), `update.sh` executado em `/opt/smartatende` (VPS 65.108.218.52): `git pull` + `deploy.sh` idempotente (build dos containers web/worker, migração via container `migrate`, nginx). Deploy concluído com web/worker saudáveis e HTTPS intacto.
- **Nota:** a stack de produção vive em `/opt/smartatende` (o `/home/AtendeIA` da VPS é um checkout antigo) — verificado por SSH antes do deploy.
- **Verificação em produção (feita):**
  - Migração `20261023211819_20261023090000_agenda_pro_module` registrada em `_prisma_migrations` e colunas novas presentes em `Appointment` (status/origin/durationMinutes/…);
  - Índices únicos parciais criados: `Appointment_professional_slot_key` e `Appointment_general_slot_key`;
  - Smoke test: `https://smartatende.com/` 200, `/entrar` 200, `/painel` e `/painel/agenda` 307 (redirecionam anônimo para login — esperado);
  - Logs de web e worker sem erros nos 5 minutos pós-deploy.

## E. Riscos remanescentes e pendências

1. **Next.js com vulnerabilidade de segurança conhecida** (16.4.0) — o próprio Next recomenda upgrade (`next upgrade --agent=security`). Pergunta feita ao dono (ver final da sessão).
2. **Teste real da IA pelo WhatsApp** exige as credenciais do dono (Meta/Evolution) — a suíte de integração cobre a lógica; o fluxo real de mensagem não foi exercitado, como nas missões anteriores.
3. E-mail de confirmação/lembrete de agendamento usa o canal de e-mail existente — não enviado de verdade neste teste.

---

## F. Pergunta pendente para o dono

O `next dev` parou nesta sessão para mostrar a recomendação de upgrade de segurança do Next.js. **Deseja que eu rode o upgrade 'security' em background num worktree Git separado? Posso usar o checkout atual se preferir.**
