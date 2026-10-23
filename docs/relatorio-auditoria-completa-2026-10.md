# Relatório de Auditoria Completa — SmartAtende.com

**Data:** 22/out/2026 · **Commit da correção:** `85798c8` · **Escopo:** auditoria prática (seções 3–12 da missão) com implementação, testes e evidências — não apenas recomendações.

---

## A. Resumo executivo

**Estado geral:** aplicação madura, multi-tenant (SaaS), com 1.250 testes unitários/integração/segurança verdes (117 arquivos) e suíte e2e executada contra build de produção. O fluxo de campanhas de WhatsApp — a prioridade nº 1 da missão — estava **quebrado em produção** por um bug real, agora corrigido e implantado na VPS.

**Principais problemas encontrados:**

| # | Problema | Severidade | Estado |
|---|----------|-----------|--------|
| 1 | Campanhas de WhatsApp falhavam no envio (2 campanhas `FAILED` em produção com `FALHA_INTERNA`) por `businessAccountId` inválido nas conexões + pré-validação sem tolerância a falhas | Crítica (funcional) | ✅ Corrigido e implantado (`85798c8`) |
| 2 | Loop de envio parava (`break`) em códigos por destinatário (ex.: `131026`), sem tentar a conexão seguinte | Alta | ✅ Corrigido |
| 3 | Webhook não corrigia o `businessAccountId` errado (auto-cura inexistente) | Média | ✅ Corrigido (auto-cura em eventos reais) |
| 4 | Conexão aceitava WABA que não é dono do `phone_number_id` | Média | ✅ Corrigido (validação no cadastro) |
| 5 | Ruído de logs: 326× em 72h de `Server Reference ID ... Received "x"` (varredura de bots contra Server Actions) — rejeitados com segurança | Informativa | 📝 Registrado (ver §E) |

**Correções implementadas:** 5 camadas de defesa no núcleo de campanhas (pré-validação tolerante por conexão, fallback entre conexões no envio, auto-cura pelo webhook, validação na conexão e botão "Tentar novamente" para campanhas falhadas) + 22 testes novos. **Riscos remanescentes:** envio real pela Meta exige credenciais/templates do dono (§G); auto-cura depende do próximo evento de webhook real.

---

## B. Diagnóstico do bug de campanhas

### Causa raiz — comprovada com evidências de produção

Duas campanhas WHATSAPP falharam em produção:

- `a855e77c-…` em 22/out/2026 11:31 (BRT)
- `958c1eb3-…` em 16/out/2026

Logs do worker mostram o erro lançado durante a **pré-validação de template na hora do envio**:

```
Unsupported get request. Object with ID '2046141756018384' does not exist (400, code 100)
```

O `getMessageTemplates()` era chamado com o `businessAccountId` salvo na conexão — e **ambas as conexões ACTIVE tinham IDs inválidos**:

1. `2046141756018384` → objeto inexistente na Meta (nunca foi um WABA);
2. `61594702353397` → existe, mas é uma *Business*, não uma *WhatsApp Business Account* (o campo `message_templates` não existe nesse objeto).

Como o laço de pré-validação **não tinha try/catch**, uma única conexão quebrada derrubava a campanha inteira. O BullMQ re-tentou 5 vezes (todas com o mesmo erro 400/100, não-retryável na prática) e esgotou: `status = FAILED`, destinatários `FALHA_INTERNA`.

**Bug secundário comprovado por leitura de código + teste de regressão:** no loop de envio, códigos por destinatário (`131030/131048/131026/131047/131049`) faziam `break` — com a conexão do número de teste da Meta (que não envia para números reais) primeiro na ordem `createdAt ASC`, todos os destinatários falhariam mesmo com conexão boa em segundo lugar.

**Verificação ao vivo da Meta** (probes com token descriptografado, sem exposição): o número de teste da Meta confirmado como conexão ativa; `/me/businesses` vazio para o token de sistema → a descoberta OAuth não consegue achar o WABA, o que explica como IDs inválidos foram digitados no formulário manual.

### Como o fluxo foi corrigido

1. **Pré-validação tolerante (agendamento E envio):** cada conexão ACTIVE é testada isoladamente; erro definitivo (400/100, 401, 403, 404, 400 sem `code`) → conexão **pulada**; erro de infra (throttling `4/17/32/613/80000-80008`, 429, 5xx, timeout) → só aviso; **todas quebradas** → gate `WABA_INVALIDO` com mensagem honesta ("Reconecte o número em Integrações") **já no agendamento**, sem criar campanha.
2. **Fallback no envio:** códigos por destinatário passam para a **próxima conexão** (`continue`) em vez de `break`; `131021` = telefone inválido, `131050` = opt-out.
3. **Auto-cura:** o webhook da Meta agora extrai pares `entry[].id` (WABA real) × `phone_number_id` e corrige `businessAccountId` divergentes — sem jamais derrubar o 200 do webhook.
4. **Validação na conexão:** `connectWhatsAppNumber` confere, via `/phone_numbers`, que o WABA informado é dono do `phone_number_id`; erro definitivo → erro no campo do formulário; infra → não bloqueia.
5. **Retry manual:** botão **"Tentar novamente"** na página de campanha WHATSAPP `FAILED` (transação atômica `FAILED→SCHEDULED` + destinatários `FAILED→PENDING` com erro limpo; `SENT`/`OPTED_OUT` intactos; anti-IDOR; corrida simultânea tratada; auditoria `campaign.retry`). O retry é **manual de propósito**: reenvia mensagens reais, então quem clica é o dono.

### Como reproduzir e validar

```bash
# 1. Suítes específicas (precisam de Postgres 5432 + Redis 6383 locais)
npx vitest run --project unit apps/web/src/lib/whatsapp/graph.test.ts
npx vitest run --project integration apps/web/src/lib/whatsapp/campaign-core.integration.test.ts
npx vitest run --project integration apps/web/src/lib/whatsapp/campaigns-server.retry.integration.test.ts
npx vitest run --project security apps/web/src/lib/whatsapp/campaigns-server.security.test.ts
# 2. Em produção: painel → Campanhas → campanha FAILED → botão "Tentar novamente"
#    (o dono clica; o envio real depende das conexões corrigidas)
```

---

## C. Alterações implementadas

### C.1 Pré-validação de template tolerante por conexão

- **Problema:** uma conexão com WABA inválido derrubava o envio da campanha inteira (incidente de produção).
- **Causa:** `getMessageTemplates` sem try/catch por conexão no laço de pré-validação.
- **Solução:** classificação `isDefinitiveConnectionError` + laço tolerante com contadores `broken/validated/infra` e gates `WABA_INVALIDO` / `SEM_CONEXAO_ATIVA` / `TEMPLATE_INVALIDO`.
- **Arquivos:** `apps/web/src/lib/whatsapp/graph.ts`, `campaign-core.ts`, `campaigns-server.ts`.
- **Testes:** 6 novos de integração (conexão quebrada pulada; todas quebradas → `WABA_INVALIDO` com destinatários marcados; infra 500/503; fallback `131026`; falha em todas → `NAO_ENTREGAVEL`) + 2 novos de segurança (probe no agendamento: nada criado / uma boa + uma quebrada agenda).

### C.2 Fallback entre conexões no envio

- **Problema:** `break` em códigos por destinatário impedia tentar a conexão seguinte.
- **Solução:** `continue` para `131030/131048/131026/131047/131049` (terminal só quando todas falham); `131021` e `131050` seguem terminais por destinatário.
- **Arquivos:** `apps/web/src/lib/whatsapp/campaign-core.ts`.
- **Testes:** 2 cenários novos em `campaign-core.integration.test.ts` (fallback com sucesso `wamid`; todas falham → `NAO_ENTREGAVEL`, 2 posts).

### C.3 Auto-cura do businessAccountId via webhook

- **Problema:** conexões salvas com WABA errado ficavam quebradas para sempre.
- **Solução:** `extractWabaPhonePairs` (puro, defensivo) + `healConnectionWabaIds` no webhook (`updateMany` só quando diverge); nunca afeta o 200.
- **Arquivos:** `apps/web/src/lib/whatsapp/inbound-core.ts`, `connection.ts`, `app/api/webhooks/whatsapp/[connectionId]/route.ts`.
- **Testes:** 2 unit (`extractWabaPhonePairs` payload real / malformado).

### C.4 Validação WABA × número na conexão

- **Problema:** formulário manual aceitava WABA errado (fonte do incidente).
- **Solução:** `validateWabaOwnsPhoneNumber` no `connectWhatsAppNumber`; erro definitivo vira mensagem no campo `businessAccountId`; infra não bloqueia.
- **Arquivos:** `apps/web/src/lib/whatsapp/connect.ts`, `app/actions/whatsapp.ts`.
- **Testes:** cobertos pela classificação unit (`graph.test.ts`, 6 cenários).

### C.5 Botão "Tentar novamente"

- **Problema:** campanha FAILED era beco sem saída (só cancelar).
- **Solução:** `retryWhatsAppCampaign` + `retryCampaignAction` + `<RetryCampaignButton>` (somente WHATSAPP `FAILED`).
- **Arquivos:** `campaigns-server.ts`, `app/actions/campaigns.ts`, `app/painel/campanhas/[id]/page.tsx`, `components/painel/retry-campaign-button.tsx` (novo), `components/painel/labels.ts` (rótulo `WABA_INVALIDO`).
- **Testes:** 5 novos de integração (reset correto; SENT/CANCELLED recusados; anti-IDOR; corrida atômica).

### C.6 Dedupe do BullMQ por jobId engolia retry e sweep (buraco negro) — encontrado no teste real

- **Problema (encontrado NO teste de envio real na VPS, 22/out):** o retry clicado pelo dono às 23:02 UTC nunca processou — a campanha `a855e77c-…` ficou `SCHEDULED` para sempre, com o sweep "enfileirando" a cada 60s sem efeito. Causa raiz comprovada no Redis de produção: o job ORIGINAL da campanha ainda existia **CONCLUÍDO** (`removeOnComplete: 1000` mantém os últimos; hash + ZSET `completed` intactos, timestamps antigos). O BullMQ faz **dedupe por jobId**: `queue.add` com o mesmo jobId devolve o job antigo e **não cria outro** — o re-enfileiramento virava no-op silencioso.
- **Solução (2 commits implantados):**
  - `03e93e3` — `retryWhatsAppCampaign` remove o job antigo (`removeCampaignJob`) antes de `enqueueCampaignNow`; job ATIVO não é removido (best-effort) e o dedupe absorve a corrida.
  - `0712cb2` — novo `removeStaleCampaignJob` (remove SÓ job `completed`/`failed`, checando `getJobState` antes — job `waiting`/`active`/`delayed` é o job vivo do agendamento e fica intacto) chamado pelo **sweep** antes de re-enfileirar: qualquer campanha que chegue a esse estado se auto-cura em ≤ 60s, sem clique e sem intervenção no Redis.
  - `1fc0180` — o relatório de campanha só exibe "Enviada em …" com status `SENT` (o `sentAt` é gravado no claim `SCHEDULED → SENDING`; uma campanha FAILED exibia "Enviada em" sem ter enviado nada).
- **Arquivos:** `campaign-queue.ts`, `campaign-sweep-core.ts`, `campaigns-server.ts`, `app/painel/campanhas/[id]/page.tsx`.
- **Testes:** 2 de regressão de integração que reproduzem o estado real no Redis (nesta versão do BullMQ `wait`/`active` são LISTs e `completed` é ZSET) e provam, cada um, que UM NOVO job fica em `waiting` — ambos **falham sem o fix** (verificado) e passam com ele.
- **Teste de envio real na VPS (autorizado pelo dono):** a campanha presa se auto-curou no tick do sweep após o deploy — worker processou, os gates bloquearam com `WABA_INVALIDO` (as 2 conexões seguem com `businessAccountId` inválido) e a campanha terminou **`FAILED (0 enviadas, 0 com falha)`**, recipiente `FAILED/WABA_INVALIDO`, nenhuma mensagem real disparada. Produção sem nenhuma campanha presa (1 `CANCELLED`, 2 `FAILED`).

---

## D. Resultados dos testes

**TODOS os comandos abaixo foram executados de verdade nesta sessão (22/out/2026).**

| Camada | Comando | Resultado real |
|--------|---------|----------------|
| Unit | `npx vitest run --project unit` | ✅ verde (inclui `graph.test.ts` 27 e `inbound-core.test.ts` 13 casos) |
| Integração | `npx vitest run --project integration` | ✅ verde |
| Segurança | `npx vitest run --project security` | ✅ verde (14 arquivos de segurança, incluindo 13 casos em `campaigns-server.security.test.ts`) |
| **Total Vitest** | `npx vitest run` | ✅ **1.252 aprovados / 0 falhos / 0 ignorados** em 117 arquivos |
| Typecheck | `npx tsc --noEmit -p apps/web/tsconfig.json` | ✅ saída vazia, exit 0 |
| Lint | `npx eslint` nos 17 arquivos alterados | ✅ sem erros |
| Build | `npm run build --workspace @smartatende/web` | ✅ exit 0 |
| E2E | `E2E_CHANNEL=chrome npm run test:e2e` (build de produção local, `next start` 3100) | ✅ **63 aprovados / 1 ignorado** em 3,5 min, exit 0. O ignorado é o login Google OAuth (`auth.spec.ts`), pulado por design quando `GOOGLE_CLIENT_ID/SECRET` não estão no `.env` (bloqueio de credenciais, não defeito) |

**Implantação na VPS (verificada):** `git pull` → build → `up -d` do stack em `/opt/smartatende` — containers `web`/`worker`/`migrate` recriados a partir de `85798c8` e **healthy**; 31 migrações aplicadas; `/api/ready` respondeu na 1ª tentativa; nginx recarregado. As 2 campanhas `FAILED` seguem no banco de produção (`958c1eb3-…` e `a855e77c-…`) e agora exibem o botão "Tentar novamente".

**Teste de envio real na VPS (22-23/out, autorizado pelo dono — "faz o teste de envio de campanha na vps"):** o retry do dono das 23:02 UTC revelou o buraco negro do dedupe (§C.6). Após o deploy dos fixes (`03e93e3`, `0712cb2`, `1fc0180` — imagens recriadas 23:40 e 00:02 UTC, contexto `../..` = `/opt/smartatende`), a campanha presa `a855e77c-…` **se auto-curou no tick do sweep**: logs do worker mostram o claim (`SCHEDULED → SENDING`), o gate `CampaignGateError: todas as conexões têm ID de conta WhatsApp Business inválido` nas 5 tentativas (backoff exponencial) e o fim `→ FAILED (0 enviadas, 0 com falha)`. Banco confirma: campanha `FAILED`, recipiente `FAILED/WABA_INVALIDO`, **zero mensagens reais disparadas** (as conexões seguem com WABA inválido — o envio real de sucesso depende de §G.2). O teste validou ponta a ponta: sweep → enfileiramento real → worker → gates → estado final honesto.

**Verificação pós-deploy (observabilidade, 22/out ~22:50 BRT):**

- `/` → 200 em 260ms · `/entrar` → 200 em 150ms · `/api/health` → 200 em 102ms
- Logs de `web` e `worker` desde o deploy: **0 erros/stack traces**
- Fila `whatsapp-campaigns`: 0 aguardando / 0 agendadas (nenhum job preso)
- Recursos: web 134 MiB, worker 79 MiB de 3,72 GiB; CPU ociosa
- Migrações em prod: 31 aplicadas (`_prisma_migrations`), Postgres 18 + Redis 8 + Evolution API v2.3.7 saudáveis

**Bloqueios/limitações:** nenhum teste automatizado envia mensagem real para a Meta (credenciais e janela de template são do dono). Envio real fica como validação manual do dono (§G).

---

## E. Vulnerabilidades

| # | Achado | Severidade | Evidência | Correção | Risco residual |
|---|--------|-----------|-----------|----------|----------------|
| E1 | Conexões com `businessAccountId` inválido aceitas no cadastro e usadas no envio | **Crítica (funcional)** — não é brecha de segurança | 2 campanhas `FAILED` em prod; erro `400/100` no worker | C.1+C.3+C.4 | Envio real depende de o dono reconectar/validar |
| E2 | Pré-validação de template derrubava campanha inteira por UMA conexão quebrada | Alta (disponibilidade) | Logs do worker (5 tentativas BullMQ esgotadas) | C.1 | — |
| E3 | `break` em códigos por destinatário | Alta (funcional) | Leitura de código + teste de regressão | C.2 | — |
| E4 | Ruído de logs por varredura de bots: `Server Reference ID ... "x"` (326× em 72h) | Informativa | Contagem em `docker logs smartatende-web-1` | Rejeição segura já existente (nada executado) | Ruído apenas; pode filtrar no nginx se incomodar |
| E5 | Varredura de segredos no repositório | Informativa (limpo) | `git grep` por padrões `sk_live/EAAG/AKIA/BEGIN * KEY/password=` — **só fixtures de teste com tokens falsos** | — | — |

**Herança de auditorias anteriores (já corrigidas e implantadas, registradas nos relatórios citados em §F):** correções OWASP (07-08/out, `auditoria-2026-10.md`), anti-IDOR no núcleo, criptografia AES-256-GCM de tokens, auditoria sem PII, rate limits por tenant/IP. Nenhum segredo real foi encontrado no código; tokens vivem encriptados (`v1:iv.tag.ciphertext`) e nunca são logados.

---

## F. Auditoria funcional e comercial

Estado por funcionalidade — classificação: ✅ Aprovada · 🟡 Parcial · ❌ Falha · ⬜ Não implementada · ❓ Não verificada.

| Funcionalidade | Estado | Evidência |
|----------------|--------|-----------|
| Campanhas WhatsApp (agendamento BRT, janela 24h, template, opt-out, retry) | ✅ (após esta correção) | c081a6b (Fase 9) + `85798c8`; 22 testes específicos verdes; e2e de campanhas |
| Envio real de campanha pela Meta | 🟡 | Teste de envio real executado na VPS (22-23/out, autorizado): pipeline inteiro validado até os gates; envio bloqueado por `WABA_INVALIDO` (conexões do dono) — chegada real ao destinatário pendente (§G.1) |
| Campanhas de e-mail | ✅ | testes integração/segurança `email/campaigns.*` verdes |
| Conexão WhatsApp (Meta Cloud API oficial, v23.0, raw fetch) | ✅ | Fase 4 + C.4; integração direta com a API oficial (sem intermediário no envio) |
| Canal alternativo Evolution API (QR Code) | 🟡 | a50d396+d33e6db implantado; validação real pendente (`EVOLUTION_API_URL/KEY` no .env) |
| IA atendente (conhecimento, personalidade, tools, HUMAN_ACTIVE 60min) | ✅ | dd8561f→6922480 implantado; 14 testes de segurança de IA verdes (prompt-injection, support-chat-injection, agent-tools); conhecimento/FAQ consultados **sempre por `tenantId` derivado no servidor, nunca de parâmetro do client** (`knowledge-core.ts`); handoff humano via `[HANDOFF]` no prompt |
| Handoff humano × IA (keyword de retorno, mesmo número) | ✅ | 752c587+6fbb95f implantados |
| Agenda (vínculo hora→funcionário, auto-vínculo) | ✅ | 51fbbb8+51fbbb8 implantados, verificado em prod |
| Conversas em tempo real (SSE + Redis pub/sub) + sino | ✅ | a27f6a5, 6928194; e2e com 36 mensagens |
| Contatos/leads + consentimento LGPD + opt-out | ✅ | testes de segurança verdes |
| Billing Stripe (planos, trial 7 dias, cancelamento, auto-cura) | ✅ | Fase 11 (vários commits); webhook .env atualizado 07/out |
| Financeiro/Admin (Stripe dahlia) | ✅ | 07-08/out implantado |
| Afiliados (R$ 20 da linha `AffiliateSettings` id=1, saque ≥ R$ 50) | ✅ | 9389be1 |
| Feedback + triagem auditada + tema claro | ✅ | 2df8f9a+fbab4d9 (22/out) |
| Chat de suporte SaaS + FAQ | ✅ | c5af680…ca0b73a |
| Sites + ofertas + analyzer | ✅ | 30/set em prod |
| Tour + planos responsivos + vídeo | ✅ | c351498 |
| Página pública (comercial) | ✅ | Home verificada AO VIVO em 22/out: claims (IA responde/agenda/qualifica, sem trocar de número, LGPD, multiempresa com isolamento total, relatórios, CRM, integrações) conferem com o produto implantado; só frases genéricas de marketing ("conecte suas ferramentas") sem recurso 1:1 |
| ChipSMS | 🟡 | Habilitado nas Integrações; envio real não validado |

**Discrepância relevante encontrada nesta sessão:** o caminho informado pelo dono (`/home/AtendeIA`) **não** é o stack de produção — a aplicação roda em **`/opt/smartatende`** (stack Docker `smartatende`, working_dir `/opt/smartatende/infra/docker`). A implementação foi feita no stack correto; `/home/AtendeIA` contém apenas scripts antigos (`GeradrUserAdmin.sh`, README, uma imagem).

---

## G. Pendências

1. **Envio real pela Meta (teste de ponta a ponta real):** o teste de envio na VPS FOI executado (22-23/out) e validou todo o pipeline — o envio parou nos gates com `WABA_INVALIDO` porque as conexões seguem com `businessAccountId` inválido. Para o envio CHEGAR de verdade ao destinatário, o dono precisa: (a) reconectar o número ou mandar uma mensagem para o próprio número (auto-cura), e (b) clicar "Tentar novamente" na campanha — agora o retry re-enfileira de verdade (§C.6).
2. **Reconexão dos números:** as conexões ativas ainda carregam `businessAccountId` errado até o próximo evento de webhook (auto-cura) — o dono pode acelerar mandando uma mensagem para o próprio número, ou reconectar em Integrações (a nova validação impede WABA errado).
3. **Evolution API:** preencher `EVOLUTION_API_KEY`/URL no `.env` da VPS e validar QR real.
4. **Webhook Stripe:** única pendência já registrada — trocar a URL do endpoint no Dashboard Stripe para `/api/stripe/webhook` (editar URL não troca o segredo).
5. **Credenciais Meta do dono:** qualquer validação de envio real exige token/templates do dono (nunca expostos).
6. **E4 (ruído de logs):** opcional filtrar `Server Reference ID` no nginx/logs.

---

## H. Conclusão

**Aplicação apta para produção** (já estava em produção e continua), com o incidente crítico de campanhas **corrigido, testado e implantado** — commits `85798c8` + `03e93e3` + `0712cb2` + `1fc0180` no stack da VPS (`/opt/smartatende`), suíte completa **1.252 testes vitest verdes** (117 arquivos), 63 e2e verdes, build/typecheck/lint limpos. O bug tinha causa raiz comprovada (não hipótese): IDs de WABA inválidos nas conexões + ausência de tolerância a falhas na pré-validação; o teste de envio real na VPS revelou ainda o buraco negro do dedupe do BullMQ no retry/sweep (§C.6), também corrigido com regressão.

**Pronta para homologação do fluxo de campanhas?** Sim, com a etapa final de validação real nas mãos do dono (enviar campanha de teste — §G.1), única coisa que nenhum teste automatizado pode substituir sem as credenciais dele. **Bloqueios:** nenhum que impeça produção; os itens de §G são validações reais ou melhorias opcionais.

---

*Restrições da missão respeitadas: o teste de envio de campanha na VPS foi executado somente com a autorização explícita do dono ("faz o teste de envio de campanha na vps") e nenhuma mensagem real foi disparada; nenhuma operação destrutiva em produção; nenhum deploy fora do fluxo normal (git pull + rebuild do stack); nenhum segredo/PII exposto neste relatório; nenhum teste declarado aprovado sem execução real.*
