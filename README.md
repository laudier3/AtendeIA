# smartatende

Atendimento automatizado por IA no WhatsApp para clínicas, consultórios, salões e negócios que vivem de agenda. SaaS multi-tenant com isolamento de dados por empresa, LGPD desde o início e trilha de auditoria.

**Status: Fase 1 concluída** — fundação do produto (monorepo, banco multi-tenant, worker BullMQ, segurança de base, CI/E2E). Cadastro, login e RBAC chegam na Fase 2.

## Quickstart (do zero)

Requisitos: Node.js ≥ 24, npm ≥ 11, Docker + Compose v2.

```bash
cp .env.example .env          # valores locais já prontos — nunca commitar o .env
npm install                   # workspaces + husky
npm run docker:up             # postgres, redis, web, worker, nginx (migrate+seed automáticos)
npm run dev                   # Next.js em http://localhost:3100 (ou http://localhost via nginx)
```

Em desenvolvimento, para iterar no banco local:

```bash
npm run db:migrate            # aplica migrations no postgres do compose (porta 5435)
npm run db:seed               # planos STARTER/PRO/BUSINESS + tenant demo + usuário OWNER
npm run db:studio             # Prisma Studio
```

## Portas desta máquina

| Serviço  | Porta host | Observação                                             |
| -------- | ---------- | ------------------------------------------------------ |
| web      | 3100       | a 3000 é de outro app do PM2                            |
| nginx    | 80         | proxy reverso p/ o web                                  |
| postgres | 5435       | 5432/5433/5434 ocupadas por outros containers           |
| redis    | 6382       | 6379/6380/6381 ocupadas por outros containers           |

## Scripts

| Script              | O que faz                                                        |
| ------------------- | ---------------------------------------------------------------- |
| `npm run dev`       | Next.js dev (porta 3100, Turbopack)                              |
| `npm run build`     | Build de produção (standalone) de todos os workspaces            |
| `npm run start`     | Sobe o build de produção do web (porta 3100)                     |
| `npm run lint`      | ESLint flat em todos os workspaces + `tests/`                    |
| `npm run typecheck` | tsc --noEmit em todos os workspaces                              |
| `npm run test`      | Vitest unit + integração (Postgres e Redis REAIS, nunca mocks)   |
| `npm run test:security` | Suíte de segurança (headers + isolamento de tenant)          |
| `npm run test:e2e`  | Playwright contra `next start` (landing, health, ready, headers) |
| `npm run worker:dev` / `worker:build` | Worker BullMQ (health-ping)                       |
| `npm run db:migrate` / `db:seed` / `db:studio` | Prisma (porta host 5435)             |
| `npm run docker:up` / `docker:down` | Stack completa (projeto compose `smartatende`)        |
| `npm run format`    | Prettier em tudo                                               |

## Estrutura

```
apps/web/            Next.js 16 App Router — landing, proxy de segurança, health/ready, worker
packages/config/     tsconfigs base + validação de env (Zod, fail-fast) + loadEnvFile
packages/validation/ schemas Zod reutilizáveis
packages/database/   Prisma 7 + adapter-pg + migrations + seed + client singleton lazy
packages/ui/         shadcn/ui (Tailwind v4, @base-ui/react)
infra/docker/        Dockerfile multi-stage + compose (nome `smartatende`) + nginx
tests/               global-setup (exige Postgres/Redis de pé) + E2E Playwright
docs/                architecture.md (log de decisões)
.github/workflows/   CI: lint → typecheck → unit → integração → segurança → build → E2E
```

## Validação da Fase 1 (gates verdes)

- `npm run lint` / `typecheck` — 5 workspaces limpos
- `npm run test` — 29 testes (unit + integração com banco real)
- `npm run test:security` — 6 testes (headers defensivos + Tenant A nunca acessa Tenant B)
- `npm run build` — standalone Next.js + bundle do worker
- `npm run test:e2e` — 3 specs (landing pt-BR com planos do banco, health, ready, headers de segurança)
- `docker compose up -d` — 6 serviços com healthchecks reais (web, worker, migrate, postgres, redis, nginx)

## Roadmap (12 fases)

1. ✅ **Fundação** — monorepo, banco multi-tenant, worker, segurança de base, CI/E2E
2. ⏭ Autenticação custom (Argon2id, sessões revogáveis) + RBAC + testes de segurança
3. Clientes, serviços, profissionais e agenda
4. WhatsApp (Cloud API oficial, webhooks assinados e idempotentes)
5. IA (agentes por tenant, tools auditadas, anti prompt-injection)
6. Inbox humano + transferência de conversa
7. Stripe (planos, assinaturas, portal)
8. Resend (emails transacionais + fila)
9. Campanhas e recuperação de clientes
10. Analytics
11. Hardening: rate limits, auditoria, LGPD, nonces na CSP
12. Deploy de produção (TLS, orquestração, observabilidade)
# smartatende
# smartatende
