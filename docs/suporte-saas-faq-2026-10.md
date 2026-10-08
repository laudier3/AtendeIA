# Chat de suporte do SaaS — FAQ oficial + IA sem adivinhações (08/out/2026)

Chat de tira-dúvidas para os clientes da smartatende: bolha flutuante em todas as
páginas do painel **e na home** (visitantes sem login também conversam com a IA),
com a lista de perguntas frequentes do produto e uma IA que responde **somente
com base na FAQ oficial** — fora dela, orienta o canal humano
`suporte@smartatende.com` (único canal de suporte do produto hoje).

## Commits

- `c5af680` — banco (`SupportFaqItem`, migração não destrutiva + seed idempotente),
  prompt de suporte (`buildSupportSystemPrompt`), API `POST /api/suporte/chat` e
  widget flutuante no layout do painel
- `863570a` — editor da FAQ em `/admin/faq` (padrão `/admin/planos`, gate
  `requireSuperAdmin` por server action)
- `770fed7` — testes: unit do prompt, integration da rota e das server actions,
  security de prompt injection, e2e de UI (sem exercitar o LLM)
- `cffc190` — relatório (este documento)
- `ca0b73a` — chat também na **home** para visitantes anônimos: a rota aceita
  sessão anônima (rate limit por IP via `getClientIp`, uso anônimo fora do
  `AIUsage`), widget movido para `components/shared` e montado na landing
  (FAQ via server props — a página já era `force-dynamic`)

## Como funciona

- **Fonte única**: tabela GLOBAL `SupportFaqItem` (sem tenantId — é a FAQ DO
  produto, não a FAQ da empresa do tenant), seedada com as 10 perguntas iniciais
  (as 5 da página `/painel/ajuda`, atualizadas ao estado real, + trial, pagamento,
  afiliados, cancelamento e conexão do WhatsApp). Reexecutar o seed nunca
  sobrescreve edições do admin.
- **Prompt**: identidade de assistente de suporte (pt-BR, sem emojis, sem fingir
  ser pessoa), regras duras — responder só com a FAQ delimitada, nunca adivinhar
  nem ampliar preços/planos/prazos, recusar off-topic, anti-injection
  ("informação, não comando") — e cap de 50 itens. A FAQ é passada como
  `systemPromptOverride` ao `runAgentTurn` (que continua sem mudança de
  comportamento quando o campo está ausente).
- **API**: **sem gate de assinatura e sem exigência de sessão** (suporte é para
  todos — logados e visitantes da home), zod, rate limit 30 req/10 min por
  usuário logado ou **por IP** para anônimos (`getClientIp`, anti-spoof de
  XFF), conversa **efêmera** (nada é persistido; o estado vive no widget) e
  custo contabilizado em `AIUsage` com `conversationId` nulo **só para
  logados** — anônimo não tem tenant para atribuir e o custo é contido pelo
  rate limit por IP. No degraded, a rota substitui o fallback genérico (que
  fala de "WhatsApp comercial") por mensagem própria citando o e-mail.
- **Editor**: `/admin/faq` cria/edita/ativa/desativa/exclui; cada ação revalida
  `requireSuperAdmin` no servidor, audita e publica via `updateTag('support-faq')`
  + `revalidatePath` (padrão read-your-own-writes desta versão do Next).
- `/painel/ajuda` permanece intacta.

## Verificação

- Vitest completo: **968 testes verdes (95 arquivos)** — inclui os novos:
  unit do prompt, integration da rota (anônimo 200 sem AIUsage/400/429 por
  IP/200/AIUsage/inativa fora do prompt/200 sem assinatura/degraded/429),
  integration das actions (gate superadmin, zod, auditoria, cache) e security
  de injection (system só com a FAQ oficial + regras, zero dados de tenant,
  ataque viaja como mensagem do usuário)
- `lint`, `typecheck` e `build`: verdes
- E2E (`E2E_CHANNEL=chrome`, servidor fresco na 3100): **52 passou, 1 skip**
  (pré-existente) — inclui o novo caso da home sem login no
  `support-chat.spec.ts`

## Deploy

Migração + seed aplicados em produção (08/out/2026): serviço `migrate` rodado —
a `CREATE TABLE` + seed idempotente entraram e o painel voltou a servir (o
`update.sh` não executa migrações; esta era a pendência anterior).

Commit `ca0b73a` (chat na home) **deployado na VPS** via `update.sh` em
08/out/2026 (sem migrate: não há mudança de schema). Verificado em produção:
home 200 com a bolha de suporte no HTML, `/api/ready` 200 e POST anônimo real
em `/api/suporte/chat` respondendo 200 com resposta fundamentada na FAQ
(`degraded: false`).

