# WhatsApp Business API multi-tenant — Fases 4, 7 e 9

Conexão do WhatsApp Cloud API por empresa (tenant), com **"Conectar com Facebook"** (OAuth), modo manual em 1 clique e webhook por conexão. Cada empresa conecta o PRÓPRIO número; mensagens são roteadas para a empresa certa e a IA responde pelo número correto. Nenhum SDK da Meta: `fetch` puro (`lib/whatsapp/graph.ts`).

## Visão geral do fluxo

```
Cliente (painel) → [ Conectar com Facebook ]
  └─ /api/whatsapp/oauth/start  → state CSRF (AES-GCM, 10 min) → dialog da Meta
       └─ /api/whatsapp/oauth/callback  → state → sessão → papel → assinatura
            → troca do code → token long-lived (~60 dias, FATAL se falhar)
            → descoberta dos números (debug_token → /me/businesses → phone_numbers)
            → 0 números: aviso · 1 número: conecta na hora · >1: picker (cookie httpOnly encriptado, 10 min)
                 └─ createWhatsAppConnection (transação: assinatura + limite do plano)
                      ├─ token de acesso → ENCRIPTADO (AES-256-GCM, AUTH_SECRET)
                      ├─ verify token → GERADO no servidor (hash + encriptado p/ exibir)
                      ├─ tokenExpiresAt ← /debug_token (expires_at; não-fatal)
                      └─ webhook automático (POST /{app}/subscriptions + /{waba}/subscribed_apps)
                           → Meta chama o GET do webhook → conexão ACTIVE
```

Mensagem recebida:

```
Meta → POST /api/webhooks/whatsapp/[connectionId] (assinatura HMAC do app secret)
  → Contact → Conversation → Message INBOUND (externalId = id da Meta; replay → skip)
  → fila BullMQ `whatsapp-replies` (fallback síncrono se Redis fora)
       └─ worker (reply-core): gates (conexão ACTIVE, assinatura, token decrypt,
          tokenExpiresAt) → skip AWAITING_HUMAN → dedupe → handoff keyword
          → comando → rate limit (só IA) → memória → IA com tools por tenant
          → envio no Graph → Message OUTBOUND
```

## Variáveis de ambiente

| Variável | Necessária | Observação |
| --- | --- | --- |
| `AUTH_SECRET` | Sim | Deriva a chave AES-256-GCM de TODOS os secrets do WhatsApp (token de acesso, verify token, cookie do picker, state OAuth). |
| `WHATSAPP_APP_ID` | Para OAuth + webhook automático + descoberta estável | ID do app da Meta (App settings → Basic). Com `WHATSAPP_APP_SECRET`, habilita: botão "Conectar com Facebook", webhook automático e `debug_token` com app token. |
| `WHATSAPP_APP_SECRET` | Idem | App Secret da Meta. Usado também na validação HMAC (`X-Hub-Signature-256`) do webhook — **nunca** vá ao navegador. |
| `WHATSAPP_ACCESS_TOKEN` | Não mais usado por conexão | Sobra do modelo antigo (um token global); as conexões por tenant carregam o próprio token encriptado no banco. |
| `WHATSAPP_VERIFY_TOKEN` | Não mais usado | O verify token agora é GERADO por conexão no servidor. |
| `APP_URL` / `NEXT_PUBLIC_APP_URL` | Sim | Base pública usada nas URLs de redirect do OAuth e do webhook (atrás do nginx o `request.url` é o host interno). |

## Configuração do app na Meta

1. Crie um app em [developers.facebook.com](https://developers.facebook.com/) → **Create App** → tipo **Business**.
2. Em **WhatsApp → Configurarm** (produto WhatsApp), anote o **App ID** e o **App Secret** (App settings → Basic) → coloque em `WHATSAPP_APP_ID`/`WHATSAPP_APP_SECRET` no servidor.
3. Adicione o produto **Facebook Login → Settings**:
   - **Client OAuth Login** = Ligado (Web).
   - **Valid OAuth Redirect URIs** = `{APP_URL}/api/whatsapp/oauth/callback` — EXATAMENTE sem barra final (senão erro 191 na troca do code).
4. **Permissions**: o dialog pede `whatsapp_business_management`, `whatsapp_business_messaging` e `business_management`. Em **Development**, só contas com papel no app (Admin/Developer/Tester) autorizam — suficiente para testar. Para produção: **App Review** dessas permissões + **Business Verification** (manual na Meta) e o app em **Live**.
5. **Embedded Signup** (`config_id`) — o fluxo "cria WABA automaticamente" — exige Tech Provider certificado; não foi implementado de propósito (ver [architecture.md](architecture.md)). O fluxo atual exige que o cliente já tenha WABA na conta da Meta (ele pode criá-la no business.facebook.com em minutos).

## Permissões necessárias (resumo)

| Escopo | Uso |
| --- | --- |
| `whatsapp_business_management` | Ler WABAs/números do cliente (descoberta) e configurar webhook. |
| `whatsapp_business_messaging` | Enviar mensagens (Cloud API) com o token do cliente. |
| `business_management` | Acesso às contas de negócio (WABA) vinculadas. |

App token (`{app_id}|{app_secret}`) é usado server-side para `debug_token` (expiração) e para as subscrições de webhook — nunca aparece no navegador.

## URLs necessárias

| URL | Uso |
| --- | --- |
| `{APP_URL}/api/whatsapp/oauth/start` | Início do OAuth (redirect 307 ao dialog da Meta). |
| `{APP_URL}/api/whatsapp/oauth/callback` | Callback do OAuth — registrar na Meta como Valid OAuth Redirect URI. |
| `{APP_URL}/api/webhooks/whatsapp/{connectionId}` | Webhook POR CONEXÃO (GET hub.challenge + POST). Com o webhook automático a Meta grava isso sozinha; no modo manual o card do painel mostra URL + verify token para colar. |

## Como o cliente conecta (experiência)

1. `/painel/integracoes` → **Conectar com Facebook** (requer sessão, papel OWNER/ADMIN/MANAGER e plano assinado).
2. Login na Meta → autoriza o app → volta para o painel.
3. 1 número → conectado na hora (`?oauth=ok`); vários → tela "Escolher número"; nenhum → aviso honesto (criar WABA primeiro).
4. O webhook é configurado automaticamente (quando o servidor tem as credenciais do app); a Meta chama o GET, a conexão vira **Conectada (🟢)** e a IA passa a responder.
5. Alternativa manual (sem OAuth): colar o **token de acesso** → "Buscar meu número" resolve WABA/número sozinhos → conexão criada com verify token gerado e webhook automático opcional (checkbox com aviso de que SUBSTITUI a config do app na Meta).

**Desconectar**: botão de remover no card (escopado por tenant — o ID de outra empresa não exclui nada). **Reconectar** o mesmo número: o `phoneNumberId` é único GLOBAL — a segunda tentativa é recusada com "Este número já está conectado neste painel" (nunca duplica); o fluxo correto é remover e conectar de novo.

## Como cada empresa é identificada

- `WhatsAppConnection.phoneNumberId` é **`@unique` GLOBAL** — um número pertence a UMA empresa (espelha a Meta: 1 número = 1 WABA). O webhook é por `connectionId` (UUID na URL, não-enumerável) e roteia por conexão → `tenantId`.
- Toda leitura/escrita de conexão exige o `tenantId` da sessão validada (anti-IDOR); o webhook (sem sessão) autentica por `connectionId` + verify token (GET) ou assinatura HMAC do app secret (POST).
- O reply-core só responde se a conversa da mensagem pertencer ao MESMO tenant da conexão (`skip:conversation`).

## Proteção das credenciais

- **Access token**: apenas ENCRIPTADO no banco (AES-256-GCM, chave derivada de `AUTH_SECRET`). Nunca sai da camada `lib/whatsapp/connection.ts` — a VIEW do painel não o inclui (nem encriptado). Nunca em logs (erros da Meta são sanitizados: o token ecoado vira `[token]`).
- **Verify token**: SHA-256 para verificação + encriptado apenas para EXIBIR no painel (a Meta exige colar na configuração manual).
- **Cookie do picker**: httpOnly, AES-GCM com `AUTH_SECRET`, 10 min, payload ≤4KB (máx. 10 números). O formulário do picker envia SÓ o `phoneNumberId` — token/WABA/display vêm do payload (fonte de verdade do servidor).
- **State CSRF do OAuth**: AES-GCM + expiração de 10 min; o `code` da Meta é single-use e nunca é logado.
- **Webhook POST**: assinatura `X-Hub-Signature-256` (HMAC com o app secret) validada sobre o corpo BRUTO antes de qualquer parse; token errado no GET → 403; assinatura inválida → 401.
- **Expiração do token**: `tokenExpiresAt` vem do `/debug_token` (`expires_at`; 0 = nunca expira → null). Expirado → o reply-core pula com `skip:token-expired` (as mensagens continuam sendo armazenadas; nada quebra silencioso) e o card do painel pede reconexão; ≤7 dias → aviso preventivo.

## Campanhas de WhatsApp (oferta do dia)

Fluxo: **Leads → aba Sites** (biblioteca) → cadastrar a URL → o servidor baixa a página (guard SSRF: https-only, IPs privados/loopback bloqueados, redirects revalidados, timeout 10s, cap 5MB, rate limit 10/h + cache 10min) e detecta plataforma (**Shopify, Nuvemshop, Tray, VTEX, WooCommerce, Loja Integrada, Wix**) → ecommerce lista **produtos** (JSON-LD, `og:product:*`, âncoras de produto) / empresa lista **páginas de anúncio** → escolher oferta → **Salvar na biblioteca**. Depois: checkboxes em **Contatos** → **Criar campanha** → oferta + texto custom + template opcional + **agendamento em Brasília** (mínimo +5min, máximo +30d; BRT fixo UTC-3, sem DST) + consentimento LGPD → fila BullMQ com delay (job por campanha + sweep de 60s como rede de segurança) → relatório por destinatário com snapshot da oferta.

### Política da Meta: janela de 24h e templates

- **Sem template aprovado**, o WhatsApp só deixa enviar para contatos que falaram com a empresa nas **últimas 24h** (inbound). A campanha envia para esses; os demais ficam **"fora da janela"** no relatório. A janela é recalculada na hora do envio (quem responder depois do agendamento entra).
- **Com template de marketing aprovado**, envia para **todos** os contatos selecionados.

Como criar o template (uma vez por empresa): Gerenciador de Negócios da Meta → **Modelos de mensagem** → categoria **Marketing** → corpo com **1 parâmetro** `{{1}}` (o app envia título + preço + link dentro dele) → enviar para aprovação (Meta aprova marketing em minutos/horas). O nome deve ser `minúsculo_com_underscore` (ex.: `oferta_do_dia`) e o idioma (pt_BR/en_US/es_ES) deve bater com o escolhido no formulário. Template inexistente/não aprovado → o envio falha com `FALHA_INTERNA` no relatório (nunca envia fora da política).

### Opt-out de marketing

O contato responde **PARE**, **SAIR** ou **STOP** (keyword isolada) → resposta automática de confirmação e o telefone é registrado no `MarketingOptOut` — campanhas futuras o filtram antes de criar os destinatários. Obrigatório pela política da Meta.

## Variáveis de ambiente (campanhas/e2e)

| Variável | Necessária | Observação |
| --- | --- | --- |
| `E2E_FIXTURES` | Só e2e local/CI | `1` habilita `/api/e2e/fixtures/site` (HTML de ecommerce/empresa fake para os testes). Nunca em produção. |
| `SITE_FETCH_ALLOWED_HOSTS` | Só e2e local/CI | CSV de hosts que o guard SSRF aceita em `http://` (ex.: `127.0.0.1,localhost`) — o servidor do e2e busca a fixture local. Em produção a lista fica vazia (https-only). |

## Testes

- **Unit** (`vitest`, sem rede): graph (envio/erros sanitizados/debug_token), crypto, oauth (state/CSRF/cookie/URL), discovery (cadeia debug_token → WABAs → números), inbound (parsing/filtro por phone_number_id), handoff, reply-core puro, webhook.security, ssrf-guard (IPs privados, redirects, cap), analyzer (JSON-LD/og:*), scheduling-core (00:00 BRT = 03:00 UTC + roundtrip).
- **Integration** (Postgres/Redis reais, fetch SEMPRE mockado): criação de conexão (limite do plano, gate de assinatura, verify token gerado, expiração via debug_token), webhook (replay por externalId, AWAITING_HUMAN preservado, assinatura), OAuth ponta-a-ponta (start/callback/picker com banco real), worker de respostas (comandos, handoff, tools, memória, token expirado), campanhas (happy path com `now` injetado, template ignora janela, opt-out, checkpoint PENDING, claim duplo, pacing, #131030→fallback), biblioteca de sites (offerId forjado rejeitado, url única, isChosen único, rescan, rate limit), segurança (IDOR, audit sem PII, cota/rate limit).
- **E2E** (`tests/e2e/specs/plans.spec.ts`, `tests/e2e/specs/campaigns.spec.ts`): conexão real com verificação do webhook; biblioteca de sites com a fixture + 2 contatos + campanha agendada (Brasília) + relatório pendente + cancelamento — nunca espera envio real (o worker não roda no servidor e2e).
- Manual (Development): cadastre um usuário teste como **Tester** no app da Meta, conecte um WABA de teste e verifique `?oauth=ok` + webhook automático.

## Diagnóstico de erros

| Sintoma | Causa provável | Ação |
| --- | --- | --- |
| `?oauth=erro&motivo=config` | `WHATSAPP_APP_ID`/`WHATSAPP_APP_SECRET` ausentes no servidor | Preencher o `.env` e reiniciar. |
| Erro 191 do Facebook na troca do code | Redirect URI diverge do registrado na Meta | Conferir `{APP_URL}/api/whatsapp/oauth/callback` sem barra final em Facebook Login → Settings. |
| `?oauth=erro&motivo=plano` | Tenant sem assinatura ativa | Assinar plano (o gate é revalidado no backend). |
| `?oauth=nenhum_numero` | A conta da Meta não tem WABA/número | Criar WABA no business.facebook.com e repetir. |
| Card "Verificação pendente" | Webhook automático falhou (sem credenciais do app ou falha na Meta) | Usar o passo manual do card (URL + verify token) — o log `[whatsapp] webhook automático falhou` aparece só com erro sanitizado. |
| `skip:token-expired` no worker | Token long-lived (~60 dias) expirou | O painel mostra o aviso — remover a conexão e conectar de novo. |
| Mensagem chega mas ninguém responde | Conversa em `AWAITING_HUMAN` (handoff), rate limit (30/10min por conexão), assinatura cancelada ou conexão ≠ ACTIVE | Conferir o badge da conversa, o status da conexão e os logs do worker. |
| Replay/duplicata de mensagem | A Meta reenviou o payload | Idempotência por `Message.externalId` (P2002 → skip) + `WebhookEvent` + dedupe `hasOutboundAfter` — não requer ação. |

Logs: tudo com prefixo `[whatsapp]`; tokens nunca aparecem (sanitização no `graph.ts`/`oauth.ts`/`meta-app.ts`); o `code` do OAuth nunca é logado (o request.url o carrega — por isso as rotas não logam a URL).
