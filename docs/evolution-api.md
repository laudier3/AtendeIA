# Evolution API — WhatsApp via QR Code (canal alternativo à Meta)

Data: 2026-10-14 · Fase: Evolution · Status: implementado (sem validação com instância real ainda)

Conexão alternativa do WhatsApp ao painel via **Evolution API v2 + Baileys (WhatsApp Web)**: o
dono da conta escolhe "WhatsApp via QR Code" em **Integrações**, escaneia o QR e a IA atende
pelo MESMO pipeline de respostas da Meta (provider adapter — nenhuma lógica de IA duplicada).
Coexiste com a Cloud API: o limite de números do plano (`whatsappNumbers`) é COMPARTILHADO
entre os dois canais.

## Configuração (servidor)

No `.env` da aplicação (nunca no frontend — as chamadas são todas server-side):

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `EVOLUTION_API_URL` | sim | URL base da Evolution API v2, ex.: `https://evolution.seudominio.com` |
| `EVOLUTION_API_KEY` | sim | apikey GLOBAL de gerenciamento da Evolution (cria/gerencia instâncias) |

Sem as duas, a integração aparece como "não configurada" no painel e todo o fluxo falha
fechado (nenhuma requisição à Evolution é feita). `AUTH_SECRET` já é exigida pelo app — é a
chave de encriptação do token da instância e do QR (AES-256-GCM, mesmo `crypto.ts` da Meta).

**Webhook**: a URL é derivada de `APP_URL` — `{APP_URL}/api/webhooks/evolution/<instanceName>`.
Cada instância criada pela aplicação configura automaticamente, na Evolution, o webhook por
eventos (`QRCODE_UPDATED`, `CONNECTION_UPDATE`, `MESSAGES_UPSERT`) com um **segredo próprio
por instância** no header `X-Smartatende-Webhook-Secret`. A autenticação do webhook compara o
SHA-256 do header com o hash gravado no banco (mesmo espírito do verify token da Meta).

## Banco de dados

- Tabela `EvolutionInstance` — UMA por tenant (`@@unique tenantId`): `instanceName` (único),
  `tokenEncrypted` e `qrEncrypted` (AES-256-GCM, nunca plaintext), `webhookSecretHash`
  (SHA-256, único — credencial de lookup do webhook), `state` (`DISCONNECTED | CONNECTING |
  CONNECTED | ERROR`), `phone`/`name` (só preenchidos quando CONNECTED), `qrCount`
  (contador do provedor — detecta QR novo sem comparar imagem), `lastError` (sanitizado).
- `Conversation.evolutionInstanceId` — canal por onde o cliente escreveu por último (regra
  "última escrita vence" com `connectionId`: escrever por um canal limpa o outro).
- Enum `WebhookSource` ganhou o valor `EVOLUTION` (idempotência de replay por
  `source_externalId`).
- **Migration**: `20261014232719_evolution_instance_qr_code` + `20261014235000_evolution_instance_webhook_secret_unique` (aplicar com `npx prisma migrate deploy`).
  Rollback: `DELETE` do registro em `_prisma_migrations` + `DROP TABLE "EvolutionInstance"` e
  `ALTER TABLE "Conversation" DROP COLUMN "evolutionInstanceId"` (enum `WebhookSource` não tem
  rollback de valor em Postgres — deixar o valor é inofensivo).

## Fluxo

1. **Conectar** (botão no card): o backend valida sessão + perfil + rate limit, revalida
   assinatura ativa e o limite do plano numa TRANSAÇÃO, cria a linha (corridas caem no P2002 e
   recuperam a vencedora — nunca duas instâncias por tenant), cria a instância na Evolution
   (Baileys, `qrcode: true`, token gerado por nós), reforça o webhook (`/webhook/set`), busca o
   QR e grava ENCRIPTADO. Falha remota → `state=ERROR` com mensagem sanitizada (o usuário
   re-tenta; nada roda sozinho).
2. **QR na tela**: polling de 5s em `/api/painel/evolution` (sessão + rate limit por tenant).
   O QR expira em ~1 min no provedor; tratamos como vencido aos **45s** e o polling refaz o
   fetch sozinho (só nos estados CONNECTING/DISCONNECTED; botão "Gerar novo QR" força).
3. **Conectou**: `CONNECTION_UPDATE open` espelha o estado, grava o número (só o validado é
   mostrado) e APAGA o QR do banco.
4. **Mensagens**: `MESSAGES_UPSERT` → Contact → Conversation → Message INBOUND (externalId
   `ev:<instanceId>:<messageId>` — ids Baileys não são únicos entre números) → `WebhookEvent`
   (replay/fora de ordem descartados) → fila `whatsapp-replies` → a IA responde via
   `sendText` da MESMA instância. Grupos, listas, status oficial, mídia e `fromMe` são
   descartados no parser. `MESSAGES_UPDATE` avança os status de entrega (monotônico, âncora
   no mesmo externalId).
5. **Desconectar**: logout na Evolution (best-effort; 404 = já deslogada) + limpa número/QR
   locais. **Remover**: apaga remoto best-effort e a linha local SEMPRE.

## Validação com instância real (pendente — nunca afirmada sem executar)

1. Subir uma Evolution API v2 com `EVOLUTION_API_URL`/`EVOLUTION_API_KEY` reais no `.env`.
2. Painel → Integrações → "WhatsApp via QR Code" → Conectar → escanear o QR com o WhatsApp
   de um número de teste.
3. Conferir: card muda para Conectada com o número; mensagem enviada ao número aparece no
   painel e a IA responde pelo mesmo número; sinos/tempo real funcionam; desconectar gera QR
   novo na reconexão.
4. Verificar no servidor Evolution que a instância foi criada com o webhook por eventos e o
   header customizado.

## Testes

- Unit: `evolution-client.test.ts` (contrato HTTP + sanitização de erros), `evolution-message.test.ts` (parsers).
- Integração: `evolution-instance.integration.test.ts`, `evolution-webhook.integration.test.ts`, `evolution-reply.integration.test.ts` (pipeline IA→sendText com LLM stubado).
- Segurança: `evolution.security.test.ts` (401/404 falha-fechada, replay, isolamento entre tenants, rate limits, nenhum secret em respostas).
- Suíte completa (unit + integration + security): `npx vitest run` (Postgres + Redis do compose precisam estar de pé).

## Limitações conhecidas

- QR Code (Baileys/WhatsApp Web) é um canal não-oficial: risco de bloqueio do número é da
  natureza do meio — a Meta Cloud API continua sendo o canal recomendado para operação
  crítica. O painel mostra os dois lado a lado por isso.
- Envio de MÍDIA não é suportado neste canal (a IA e o painel enviam texto).
- A integração real ainda não foi validada contra uma instância funcional da Evolution API
  (toda a camada remota é testada com o contrato documentado da v2).
