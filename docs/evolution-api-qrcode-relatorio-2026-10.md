# Relatório — Conexão do WhatsApp via QR Code (Evolution API)

**Data:** 14/out/2026 (atualizado 15/out) · **Commit:** `a50d396` → `562fc80` · **Status:** implementado, testado e **deployado em produção** (VPS, https://smartatende.com).

---

## 1. O que foi implementado

Canal alternativo de conexão do WhatsApp via **QR Code (Evolution API / Baileys)**, coexistindo com a Cloud API oficial da Meta, sem regressão em nenhum fluxo existente:

- **Conexão** — usuário logado → Integrações → opção Evolution. O backend verifica permissão (`canManageTenant`) e assinatura ativa, e cria/recupera uma **instância exclusiva por tenant** (chave `@@unique tenantId` no banco; corrida de duplicação resolvida recuperando a instância vencedora via P2002 — nunca há 2 instâncias para o mesmo tenant).
- **Limite do plano compartilhado** — o mesmo `plan.limits.whatsappNumbers` (1/2/5) usado pela Meta vale para a Evolution; a conexão é recusada quando o limite conjunto é atingido.
- **QR Code** — exibido no painel com TTL de 45 s (refresh preguiçoso no polling de 5 s, botão de regenerar); `QRCODE_UPDATED` do webhook só grava QR com `count` maior (nunca um QR antigo sobrescreve um novo); `CONNECTION_UPDATE open` apaga o QR gravado.
- **Estados** — `DISCONNECTED / CONNECTING (aguardando scan) / CONNECTED / ERROR`, com atualização automática sem reload da página (polling + SSE) e erros sanitizados (nunca secrets nem detalhes internos).
- **Mensagens** — webhook da Evolution → **mesmo pipeline de IA existente** (`processWhatsAppReply`) via **provider adapter** (`reply-channel.ts`): a lógica de resposta NÃO foi duplicada; o worker resolve o canal (Meta ou Evolution) por loader sem mudanças no processador. O número conectado só aparece no painel depois de validado pelo webhook `open`.
- **Envio** — respostas da IA saem por `POST /message/sendText` na instância do tenant; o humano respondendo pelo painel usa o **mesmo canal por onde o cliente chegou** (Evolution primeiro quando a conversa veio dela).
- **Desconexão** — com confirmação no painel; `logout` + `delete` na Evolution (tolerante a 404) e remoção local.
- **Segurança** — token da instância e QR **encriptados em repouso** (AES-256-GCM, mesmo `encryptSecret` da Meta); segredo do webhook armazenado **somente como SHA-256** (`webhookSecretHash` único); webhook autentica por instância (401 sem segredo/forjado, 404 segredo de outra instância — falha-fechada); dedup de replay via `WebhookEvent` + P2002 (idempotente); eventos fora de ordem ignorados monotonicamente; grupos/fromMe/mídia/status são ack sem processar; nenhum erro interno derruba o 200 (evita loop de retry do provedor); rate limits por instância (respostas) e por tenant (status 40/60 s, ações 10/60 s); isolamento por tenant em todo o fluxo; sem secrets em logs, respostas HTTP ou no cliente (a apikey global nunca chega ao frontend).

## 2. Arquivos/módulos alterados (principais)

**Novos — Evolution:**
- `apps/web/src/lib/evolution/evolution-client.ts` — cliente HTTP centralizado da Evolution (timeout 15 s, sanitização de erros, nenhuma chamada sem configuração)
- `apps/web/src/lib/evolution/evolution-instance.ts` — criação/recuperação de instância, QR, estado, disconnect, handlers de webhook (tudo transacional quando toca o banco)
- `apps/web/src/lib/evolution/evolution-message.ts` — parsers defensivos (`unknown` → tipo interno; nunca lançam)
- `apps/web/src/app/actions/evolution.ts` — server actions (conexão/QR/disconnect)
- `apps/web/src/app/api/painel/evolution/route.ts` — status/Qr para o polling do painel (sessão + rate limit por tenant)
- `apps/web/src/app/api/webhooks/evolution/[instanceName]/route.ts` — webhook da Evolution
- `apps/web/src/components/painel/evolution-connect-card.tsx` — card de conexão na área Integrações
- `docs/evolution-api.md` — documentação técnica (env, fluxo, testes, limitações)

**Alterados (sem quebra de contrato):**
- `apps/web/src/lib/whatsapp/reply-channel.ts` (novo) + `reply-core.ts` (loader por canal — Meta inalterada no caminho) · `reply-queue.ts` · `conversation-core.ts` · `rate-limit-core.ts` · `rate-limit-service.ts` · `webhook-events.ts` · `analytics.ts` · `app/painel/integracoes/page.tsx` · `app/api/painel/conversas/[id]/messages/route.ts` · `packages/config/src/env.ts` (novas envs opcionais) · `.env.example` (sem secrets)

**Correção real encontrada pelos testes:** o parser de `fromMe` checava só o topo do payload; versões da Evolution colocam o flag **dentro de `key`** — eco do próprio número teria entrado no fluxo como mensagem de cliente. Corrigido para checar as duas posições (testes cobrem ambas).

## 3. Migrations

- `20261014232719_evolution_instance_qr_code` — tabela `EvolutionInstance` (tenant, nome, estado, telefone/remoteJid, token+QR encriptados, `webhookSecretHash`, timestamps)
- `20261014235000_evolution_instance_webhook_secret_unique` — índice único em `webhookSecretHash` (credencial do webhook resolve UMA instância — mesma técnica do `verifyTokenHash` da Meta)

Reversíveis (`DROP INDEX` / `DROP TABLE`). **Aplicadas em produção** (verificado via `_prisma_migrations`, ambas `finished_at` preenchido).

## 4. Testes executados + resultados

- **68 testes novos** em 6 arquivos: unit (28: client 11 + parsers 17), integração (31: instância 13 + webhook 10 + resposta 8), segurança (9)
- **Suíte completa: 1066 testes / 103 arquivos — todos verdes** (unit + integration + security, Postgres e Redis reais nos dois últimos)
- Nenhum teste foi removido ou enfraquecido para a suíte passar; cada falha encontrada foi corrigida no código (ex.: o gap real do `fromMe` acima) ou no fixture do teste
- Cobertura de segurança nos testes: 401/404 falha-fechada, replay sem duplicação, isolamento entre tenants, secrets nunca em respostas HTTP, 429 no limite, fetch-tripwire (qualquer rede real falha alto)

## 5. Build/typecheck

- ✅ `next build` (Turbopack) — compila e type-checa, inclusive os arquivos de teste
- ✅ Bundle do worker (`apps/web/.worker/index.mjs`, 2,7 MB) — confirma que o provider adapter é worker-safe
- ✅ Deploy em produção concluído (web + worker saudáveis, nginx recarregado)
- ⚠️ `eslint`: erro de ambiente pré-existente (`Definition for rule '@next/next/no-img-element' was not found`) — reproduzido em arquivos commitados não tocados (`user-avatar.tsx`); não é regressão desta feature. O `<img>` do QR segue o padrão do repo (user-avatar, profile-form etc.)

## 6. Riscos/limitações restantes

- A integração real foi validada em produção em 15/out (seção 11): webhook na URL exata + auth por header funcionando contra a Evolution REAL; o QR nasce em ~5s na v2.3.7. **Falta o dono escanear o QR no celular** para fechar o ciclo CONNECTED → mensagem → resposta da IA.
- Canal **não oficial** (Baileys/WhatsApp Web): risco de bloqueio do número pelo WhatsApp — cabe ao usuário decidir usar.
- **Somente texto** — sem envio/recebimento de mídia neste canal (mídia recebida é ignorada com ack).
- Sem loop infinito de reconexão: a reconexão é manual (botão) ou via webhook; o polling não dispara chamadas de conexão.

## 7. Variáveis de ambiente necessárias

| Variável | Onde | Status |
|---|---|---|
| `EVOLUTION_API_URL` | backend (VPS `.env`) | **pendente de preencher** (vazia em produção → recurso mostra "não configurado" com degradação segura) |
| `EVOLUTION_API_KEY` | backend (VPS `.env`) | **pendente de preencher** (nunca exposta ao frontend) |

Sem elas, nada quebra: o card informa que o canal não está configurado e o pipeline responde `skip:not-configured`.

## 8. Passos manuais restantes

1. **Preencher `EVOLUTION_API_URL` e `EVOLUTION_API_KEY`** em `/opt/smartatende/.env` (as chaves já existem vazias, backup do `.env` feito antes) e rodar `bash /opt/smartatende/update.sh`.
2. **Validar com uma instância real**: conectar pelo painel → escanear o QR no celular → conferir o estado CONNECTED e o número → enviar mensagem e ver a IA responder → desconectar e reconectar.
3. Se o contrato real da Evolution divergir em algum evento (versões antigas do Baileys), ajustar os parsers em `evolution-message.ts` — é o único ponto de formato.

## 9. Deploy em produção (VPS)

- Produção = `/opt/smartatende` (stack `smartatende-*`). O `/home/AtendeIA` é um checkout antigo de 26/set sem containers — **não** é a produção.
- Feito: pull (`cc1fee5 → a50d396`), backup do `.env`, `EVOLUTION_*` vazias adicionadas, `update.sh` (migrate + seed + build + recriação de web/worker + nginx reload).
- Verificado em prod: migrations aplicadas, tabela `EvolutionInstance` criada, `GET /api/painel/evolution` → **401** sem sessão, `POST /api/webhooks/evolution/*` → **401** falha-fechada, home → 200, containers saudáveis.

## 10. Notas de processo

- Nenhum dado fictício/mock na implementação final (stubs existem somente nos testes).
- Nenhum secret em log, resposta HTTP ou cliente; QR/token gravados encriptados; segredo do webhook só como hash.
- Contratos existentes preservados: o fluxo Meta permanece byte-compatível (suíte de regressão completa verde), inclusive envio do humano, handoff, opt-out e rate limits.

## 11. Validação REAL em produção (15/out) e as 3 correções que ela exigiu

Validado contra a Evolution API real (container na VPS), instância criada pelo painel do dono:

1. **byEvents:false** (c8149c4) — com `byEvents:true` a Evolution 2.2.3 APPENDA o sufixo do evento na URL do webhook (`…/connection-update`) e a rota única 404; com false as entregas caem na URL exata (confirmado no access log do nginx: `POST /api/webhooks/evolution/<instância>` → 200).
2. **Parsing do QR em dois formatos** (c8149c4) — `/instance/connect` real devolve `{count:0}` sem imagem até o Baileys conectar, e depois `base64`+`count` NO TOPO (o webhook aninha em `qrcode`). Ausência de QR virou `null` suave (CONNECTING, sem erro) em vez de 502.
3. **Cooldown de 30s no polling sem-QR** (4143009) — cada `GET /instance/connect` reinicia a tentativa do Baileys; o polling de 5s do card mantinha o count preso em 0. O cooldown vale só quando NÃO há QR gravado (o refresh por TTL de 45s e o botão "Gerar novo QR" seguem imediatos).
4. **Imagem v2.2.3 → v2.3.7** (causa raiz do "QR não gera") — a 2.2.3 empacota um Baileys antigo (versão 2.3000.x do WhatsApp Web, `isBelowHard:true` no check-update): o WebSocket conectava mas o noise handshake caía em `decodeFrame` ("Connection Failure") a cada ~2s. Com a v2.3.7 (dez/2025), QR gerado em **~5s** e contrato do webhook revalidado.
5. **QR em branco na 2.3.7 — contrato real do webhook muda em 4 pontos** (562fc80) — o payload capturado na VPS mostrou: (a) o base64 JÁ vem com o prefixo `data:image/png;base64,` e o painel montava o prefixo de novo → prefixo duplicado → imagem em branco; (b) os eventos passaram para caixa baixa pontuada (`connection.update`, `qrcode.updated`, `messages.upsert`…) — a rota normaliza (minúsculo, sem separadores) e aceita as duas grafias; (c) o QR aninha em `data.qrcode` e o webhook NÃO envia `count` — dedup passa a ser pela própria imagem (decrypt + comparação, contador local incrementa); (d) `connection.update` aninha o estado em `data.state` e `messages.upsert` aninha a mensagem sob `data` (âncora: campo `key`). Sem (b)/(d), o CONNECTED após o scan nunca seria aplicado. 8 testes novos; suíte completa 1077 verdes.

Cadeia comprovada de ponta a ponta em produção: painel → create na Evolution (contrato certo) → webhook na URL exata com header → auth por hash → QR gravado encriptado no banco. Pendência única do dono: **escanear o QR no celular** para fechar CONNECTED → mensagem → resposta da IA.
