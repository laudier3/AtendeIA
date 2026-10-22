# Relatório final — Sistema de Feedback + Tema Claro por padrão + Painel Admin

**Data:** 22/out/2026 · **Branch:** main · **Ambiente:** local + VPS de produção (smartatende.com)

## 1. Diagnóstico (Fase 1)

- **Stack:** monorepo Turborepo — `apps/web` (Next.js 16 + App Router), `packages/{database,validation,ui,config}`; Prisma 7 (client versionado), Postgres 5436 + Redis 6383 (containers), Vitest 4 projetos + Playwright e2e (porta 3100, `E2E_CHANNEL=chrome`).
- **Tema:** cookie `smartatende_theme` + script anti-flash no `<head>`; tokens oklch centralizados em `packages/ui/src/styles/globals.css` (`:root` claro, `.dark` escuro); `ThemeSync` + `ThemeToggle` + evento `THEME_EVENT`. O padrão estava **escuro** (`DEFAULT_THEME='dark'` + `dark` hardcoded no `<html>`).
- **Admin:** `requireSuperAdmin`/`requireSuperAdminApi` (RSC + API), primitivos `AdminPageHeader/AdminList/AdminBadge/AdminPagination/AdminSearchForm/AdminEmpty`, server actions com zod + `revalidatePath`, auditoria no `AuditLog`. Navegação era uma lista PLANA sem hierarquia.
- **Referência obrigatória (NutriGuard, `/home/hk/projetos/nutriguard/`):** inspecionada sem modificações. Formulário de feedback em modal com categoria (SUGESTÃO/PROBLEMA/CRÍTICA/ELOGIO), prioridade, nota de satisfação 1–5 (estrelas), origem da página, sanitização de caracteres de controle, triagem administrativa com histórico de status.

## 2. Sistema de feedback implementado

### Usuário (painel)
- **Entradas:** item "Enviar feedback" no menu do usuário do header + link no rodapé do chat de suporte (ambos disparam o evento `smartatende:open-feedback`; o diálogo é montado UMA vez no layout do painel).
- **Formulário (modal Base UI):** categoria (Sugestão/Bug/Reclamação/Elogio), título (5–120), descrição (10–5000), prioridade (Baixa/Média/Alta, default Média), nota de satisfação opcional 1–5 (estrelas com toggle), origem automática (`usePathname`, exibida e enviada).
- **UX:** anti duplo envio (botão desabilita + guard no handler), estado "Enviando…" com spinner, sucesso com confirmação, erro com `role="alert"`, reset completo ao fechar.

### Backend
- **Modelo `Feedback`** (migração reversível `20261022022413_feedback`): enums `FeedbackCategory/FeedbackPriority/FeedbackStatus`, vínculo opcional a `User`/`Tenant` (FK `SetNull` — o registro sobrevive à remoção de autor/empresa), `sourcePage`, `satisfaction`, `lastStatusChangedAt/By`, índices por status/categoria/tenant/user + createdAt.
- **`POST /api/feedback`:** 401 sem sessão → rate limit fixo 5/hora por usuário no Redis (mesmo mecanismo do chat, fallback em memória) → zod com **sanitização de caracteres de controle** (mantém `\n\t\r`) → tenant derivado **da sessão** (o client nunca informa identidade/escopo — sem vazamento entre tenants) → 201/400/429/500.
- **XSS:** textos nunca passam por `dangerouslySetInnerHTML`; React escapa tudo na renderização.

### Admin (`/admin/feedback`)
- **Lista:** busca (título/descrição/autor), filtros por status/categoria/período (7/30/90 dias) via allowlist de query params, paginação preservando filtros, badges de categoria/status/prioridade/satisfação, autor·empresa·data·origem.
- **Detalhe:** conteúdo completo, autor/empresa, **triagem** de status + prioridade (server action com `requireSuperAdmin` revalidado no servidor, transições **reversíveis**), **histórico** de triagem vindo do `AuditLog` existente (actions `admin.feedback_status_changed`/`admin.feedback_priority_changed`, metadata `{feedbackId, previous, new}` — nunca o conteúdo).
- O registro **nunca é apagado** — status só transiciona; a triagem fica auditada.

## 3. Tema claro por padrão

- `DEFAULT_THEME='light'` + remoção do `dark` hardcoded no `<html>`: **usuário novo sem preferência salva começa no claro**; o script anti-flash só adiciona `dark` quando o cookie diz dark — **sem flash escuro na primeira visita**.
- Preferências salvas e o toggle permanecem intactos; `ThemeSync`/`ThemeToggle` seguem lendo o mesmo cookie.
- **Contraste no claro:** ícones coloridos do sidebar/header/tour/planos/leads passaram de `text-*-400` (fraco no claro) para `text-*-600 dark:text-*-400`.
- **Sem regressão de hidratação:** spec `theme.spec.ts` reescrito — padrão claro → toggle → persistência do cookie → mockups `div.dark` → volta ao claro. Verde no e2e.

## 4. Painel admin — melhorias

- **Navegação hierárquica:** grupos rotulados (Visão geral / Gestão / Afiliados / Operação / Suporte / Sistema) no `admin-nav.tsx`, sem mudar rotas existentes (verificado contra o diretório `apps/web/src/app/admin/`).
- **Feedback** segue os primitivos do admin (listas, badges, paginação, busca, empty state) — mesma linguagem visual do resto do painel.

## 5. Validação contínua (Fases 4–5)

| Etapa | Resultado |
| --- | --- |
| `npm run typecheck` (5 tarefas) | ✅ |
| `npm run lint` (5 tarefas, 0 erros 0 warnings) | ✅ |
| `npm run test` (Vitest unit/integration/security) | ✅ **1217 testes** (eram 1198; +19 novos: 11 unit de schema + 8 integration do núcleo) |
| `npm run build` (produção) | ✅ |
| `npm run test:e2e` (E2E_CHANNEL=chrome, 14 specs) | ✅ **61 passed, 1 skipped** (5,1 min) |

**Novos testes:**
- Unit (`packages/validation/src/schemas.test.ts`): feedbackCreateSchema (limites, sanitização de controle, enums, nota 1–5, origem), feedbackAdminUpdateSchema (UUID, pelo menos uma mudança).
- Integration (`apps/web/src/lib/feedback/feedback-core.integration.test.ts`, banco real): criação com defaults, busca por título/descrição/email/nome, filtros categoria/status/período, paginação sem repetição, visão multi-tenant do admin com detalhe por empresa, triagem com AuditLog (status+prioridade, reversível, sem mudança = sem log, `not_found`).
- E2E (`tests/e2e/specs/feedback.spec.ts`): envio completo pelo menu (sucesso + origem automática), entrada pelo chat de suporte, triagem do admin (busca → detalhe → status → histórico → badge na lista); `theme.spec.ts` reescrito para o padrão claro.

**Regressão:** suíte e2e completa (auth, painel, campanhas, billing, agenda, suporte, tema, tour…) verde — nada quebrado pelas mudanças de tema/nav/layout.

## 6. Segurança

- Permissões revalidadas no servidor em TODA ação (POST → sessão; triagem → `requireSuperAdmin`).
- Rate limit por usuário (Redis) no envio; limites de tamanho no zod; sanitização de caracteres de controle.
- Tenant sempre derivado da sessão (anti cross-tenant); filtros de listagem por allowlist (nunca string livre no Prisma).
- XSS coberto por renderização React + sanitização; nada de `dangerouslySetInnerHTML`.
- Migração aditiva e reversível (sem comandos destrutivos no banco).

## 7. Arquivos

**Novos:** `packages/database/prisma/migrations/20261022022413_feedback/`, `apps/web/src/lib/feedback/{labels,feedback-core}.ts` (+ integration test), `apps/web/src/app/api/feedback/route.ts`, `apps/web/src/app/actions/feedback.ts`, `apps/web/src/components/shared/feedback-dialog.tsx`, `apps/web/src/components/admin/feedback-actions.tsx`, `apps/web/src/app/admin/feedback/{page,[id]/page}.tsx`, `tests/e2e/specs/feedback.spec.ts`.

**Alterados:** `schema.prisma` (+client gerado), `packages/validation/src/schemas.ts` (+tests), tema (`theme-cookie.ts`, `layout.tsx`, `theme-sync.tsx`, `theme-toggle.tsx`), contraste de ícones (`sidebar.tsx`, `header.tsx`, `tour-modal.tsx`, `plans-section.tsx`, `leads/[id]/page.tsx`), `admin-nav.tsx` (grupos), `painel/layout.tsx` (diálogo + link do chat), `support-chat-widget.tsx` (prop `feedbackLink`), `tests/e2e/specs/theme.spec.ts`.

## 8. Deploy na VPS

- Caminho real confirmado: **`/opt/smartatende`** (o stack de produção; `/home/AtendeIA` é cópia antiga — os containers ativos apontam para `/opt/smartatende/infra/docker`).
- Fluxo usado: `git pull --ff-only` + `bash deploy.sh` (regenera override, roda `migrate`, rebuilda web/worker, reload do nginx). Commit `2df8f9a` publicado no `main` e deployado.
- **Verificado em produção (22/out):**
  - Migração `20261022022413_feedback` aplicada (`_prisma_migrations` do banco de prod);
  - `https://smartatende.com` → 200, `<html>` **sem** `dark` (tema claro por padrão em prod);
  - `POST /api/feedback` sem sessão → **401**;
  - `GET /admin/feedback` sem sessão → **307 → /entrar** (requireSuperAdmin).
  - Containers web/worker/nginx/migrate saudáveis; deploy.sh concluiu com "✅ Deploy concluído".

## 9. Pendências

- Nenhuma pendência de dono introduzida por esta evolução. (Pendências pré-existentes do produto seguem as anotadas nas memórias: endpoint Stripe `/api/stripe/webhook`, credenciais Meta/Evolution para validação real.)
- O envio real de e-mail em triagem/resposta ao autor de feedback não existe (fora do escopo desta fase — o produto não tem sistema de notificação ao autor; o histórico fica no admin).
