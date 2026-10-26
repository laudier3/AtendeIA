# Relatório — Sincronização dos dados da empresa (modal de configuração × página "Dados da empresa para a IA")

**Data:** 25/out/2026
**Commit:** `19077c4` (main, push para o remoto)
**Deploy:** verificado na VPS (https://smartatende.com)

## Pedido

> "o modal das informações da empresas tem que ta vinculado com as informações da empreas que fica em configuraçoes e Dados da empresa para a IA, tem que ta sincronizados"

## O problema

Havia DUAS fontes para os mesmos dados da empresa:

1. **Modal de configuração obrigatória** (CompanyConfig) — `description`/`address`/
   `aiGreeting`/`aiPresentation`/`humanTransferRules`, usado pela IA via `getCompanyProfile`.
2. **Form "Dados da empresa para a IA"** (`/painel/configuracoes/empresa`) — itens
   `AgentKnowledgeItem` INFO por título fixo (`'Sobre a empresa'`, `'Endereço'`, …),
   usados pela tool `get_business_info`.

Editar em um lugar não refletia no outro; a IA podia ler valores divergentes.

## Solução — CompanyConfig como fonte única

- **Escrita:** o form de informações grava 'Sobre a empresa'/'Endereço' via nova
  `upsertCompanyIdentityPartial` (upsert em CompanyConfig, degrada a revisão para
  INCOMPLETE — mesma semântica do modal). Só 'Formas de pagamento'/'Contato'
  continuam como INFO (são conteúdo do usuário, não identidade).
- **Leitura:** `getCompanyInfo` lê `description`/`address` do CompanyConfig;
  `get_business_info` da IA **exclui** os títulos legados do query (nunca lê dado
  divergente, mesmo que um legado ainda esteja ativo).
- **Extras da IA:** saudação/apresentação/regras de humano agora editáveis também na
  página, pelo MESMO upsert do passo 2 do modal (novo componente compartilhado
  `company-ai-extras.tsx` + action `saveCompanyAiExtrasAction`).
- **Seed one-way:** salvar a identidade semeia o INFO 'Contato' uma única vez
  (`E-mail: … · Telefone: …`); regravar a identidade NUNCA sobrescreve o item.
- **Limites alinhados** nos dois lados (description 2000 / address 300) — o teto
  maior prevalece para nunca rejeitar dado válido.
- **Migração data-only** `20261025220000_company_info_sync`:
  1. backfill `COALESCE(description/address)` do item INFO legado ativo;
  2. cria a linha CompanyConfig (INCOMPLETE) para tenants com conteúdo legado sem linha;
  3. desativa os 2 títulos legados.
- **Constantes centralizadas** em `company-config-shared.ts` (`COMPANY_INFO_TITLES`)
  para evitar ciclo de imports entre company-config-core e company-info-core.

## Arquivos

| Arquivo | Mudança |
|---|---|
| `apps/web/src/lib/company-config-shared.ts` | novo módulo: `COMPANY_INFO_TITLES` |
| `apps/web/src/lib/company-config-core.ts` | `upsertCompanyIdentity` em `$transaction` (seed one-way de contato) + nova `upsertCompanyIdentityPartial` |
| `apps/web/src/lib/ai/company-info-core.ts` | reescrito: lê CompanyConfig; salva via partial + INFO só dos 2 títulos restantes |
| `apps/web/src/lib/ai/agent-tools.ts` | `get_business_info` exclui os títulos legados |
| `apps/web/src/app/actions/company.ts` | `saveCompanyInfo` passa `userId`; revalidate de `/painel/configuracoes` |
| `apps/web/src/app/actions/company-config.ts` | `aiExtrasSchema` + `saveCompanyAiExtrasAction`; limites alinhados |
| `apps/web/src/components/painel/company-setup/company-ai-extras.tsx` | NOVO: campos/action compartilhados (modal + página) |
| `apps/web/src/components/painel/company-setup/company-setup-modal.tsx` | passo 2 usa o componente compartilhado |
| `apps/web/src/components/painel/company-setup/company-identity-form.tsx` | maxLength alinhado (2000/300) |
| `apps/web/src/app/painel/configuracoes/empresa/page.tsx` | novo card "Saudação e apresentação da IA" + descrições |
| `packages/database/prisma/migrations/20261025220000_company_info_sync/` | NOVO: backfill + INSERT + desativação |
| testes de integração (3 specs) | 7 casos novos; reescrita do company-info-core |
| `tests/e2e/specs/empresa-sync.spec.ts` | NOVO: 4 testes cruzando os 2 formulários no banco REAL |

## Testes

- **Vitest: 1387/1387 verdes** (eram 1380 — 7 casos novos).
- **E2E: 79 verdes (78 passed + 1 skipped)** — inclui os 4 novos do `empresa-sync.spec`:
  os dois formulários leem a MESMA fonte; cada um grava na MESMA linha do outro;
  o card de saudação grava os extras do modal.
- Typecheck, build (44.9s), `worker:build`, lint (0 erros) verdes.
- Probe real do modal no Chrome: passo 2 renderiza `cc-ai-greeting/presentation/handoff`.

### Gotcha do e2e (documentado no spec)

`fill()` do Playwright NÃO seleciona o conteúdo de textareas uncontrolled deste app
(React 19 + Chromium) — o texto CONCATENA na posição 0 em vez de substituir.
Workaround: `click()` + `press('Control+A')` + `fill()` (helper `fillTextarea`).

## Deploy (VPS)

- `ssh root@65.108.218.52 'cd /opt/smartatende && bash update.sh'` — web e worker
  healthy, migrate container rodou.
- **Migração aplicada em prod:** `20261025220000_company_info_sync | t`.
- **Dados de prod:** 0 itens INFO legados ativos, 1 CompanyConfig com descrição
  (tenant real do dono).
- Smoke: site 200, `/api/ready` 200, logs do web sem erros.

## Pendências (do dono, de antes)

- Reconectar o número na Meta (envio real de campanha).
- Stripe checkout real + credenciais Evolution (`.env`).
