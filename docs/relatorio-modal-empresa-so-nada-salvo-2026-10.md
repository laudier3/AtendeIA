# Modal de dados da empresa: só abre sozinho quando não há nada salvo

**Data:** 25/out/2026
**Commit:** f3d02ab (deploy na VPS)
**Escopo:** comportamento de abertura automática do modal de configuração da empresa no painel.

## Pedido

O modal de configuração da empresa reabria sozinho a cada 5 minutos enquanto a
configuração estivesse incompleta — inclusive para empresas que JÁ tinham
dados salvos (status `INCOMPLETE`). O dono pediu: com qualquer dado já
preenchido, o modal **não aparece mais**; só continua aparecendo quando não
há **nada** salvo.

## Mudança

Tudo no client (`CompanySetupProvider`, montado no `painel/layout`):

- `shouldAutoOpen` (montagem) e o timer de 5 min (reabertura) agora só disparam
  quando o status efetivo é `NOT_CONFIGURED` (nenhum dado salvo).
- Com `INCOMPLETE` ou `COMPLETE`, o modal **nunca** abre sozinho — continua
  disponível manualmente pelo botão das Configurações (o mesmo modal único do
  provider).
- Texto do modal e comentários atualizados: "o modal só abre sozinho enquanto
  a empresa não tiver nenhum dado salvo".

O status continua decidido **sempre no backend** (`checkCompanyConfigStatusAction`
→ `getEffectiveCompanyConfigStatus`) — o browser não decide nada; só a
cadência/localStorage de conveniência permanece como antes.

Arquivos:

- `apps/web/src/components/painel/company-setup/company-setup-provider.tsx`
- `apps/web/src/components/painel/company-setup/company-setup-modal.tsx`
- `apps/web/src/app/painel/layout.tsx`

## Verificação

- Typecheck (5 workspaces) ✔
- Vitest: 1387 testes verdes ✔
- ESLint nos arquivos alterados ✔
- Deploy na VPS (65.108.218.52, `/opt/smartatende`) ✔ — rebuild de web/worker
  via `docker compose up -d --build`, smoke do healthcheck.
