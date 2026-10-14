# Auditoria, Correção e Testes — Campanhas via WhatsApp Cloud API da Meta

**Data:** 13/out/2026 · **Projeto:** SmartAtende (monorepo) · **Escopo:** envio de campanhas de marketing via WhatsApp Cloud API (Graph API)

---

## A. Resumo da auditoria

Foi feita uma auditoria ponta a ponta do caminho de envio de campanhas:

`agendamento (campaigns-server) → fila BullMQ (whatsapp-campaigns) → processador → core de envio (campaign-core) → Graph API (graph.ts) → webhook de statuses (status-core) → relatório do painel`

Também foi auditado o fluxo de entrada que alimenta a janela de 24h e o opt-out (reply-core → marketing-opt-out). **8 lacunas** foram encontradas e corrigidas (seção B), **30 testes** foram criados/atualizados (seção C) e a suíte completa ficou verde: **998/998 testes** em 97 arquivos (unit + integração + segurança), `tsc --noEmit` sem erros e ESLint com 0 erros (3 warnings pré-existentes, não relacionados).

**Honestidade do escopo:** nenhum teste real foi executado contra a Meta (sem credenciais/autorização do dono), nenhuma mensagem real foi enviada, nenhuma campanha de produção foi disparada e nenhuma migração destrutiva foi feita — a única migração é aditiva (`messageId` em `CampaignRecipient`). Tudo o que depende de acesso à conta Meta ou de decisão do dono está na seção E (Pendências). A conformidade foi verificada contra a documentação pública oficial da Meta (fontes na seção D) — **não** contra uma conta Meta real.

---

## B. Problemas e correções

### B1. Opt-out por keyword ignorado em conversas atendidas por humano ou apagadas — **CRÍTICO**
**Problema:** `processWhatsAppReply` pulava conversas em `HUMAN_ACTIVE`/`AWAITING_HUMAN` ANTES de tratar a keyword de opt-out. Cliente que mandasse "SAIR" enquanto o humano atendia (ou com a conversa apagada no painel) não era registrado no suppression list e continuava recebendo campanhas — violação direta da política da Meta (o descadastro precisa ser honrado imediatamente, em qualquer estado).
**Correção:**
- `apps/web/src/lib/whatsapp/reply-core.ts` — novo passo 5b, com PRIORIDADE sobre os gates de estado: `detectOptOutRequest` → `registerWhatsAppOptOut` **sempre**; conversa apagada → `skip:deleted` (registro feito, nada a responder); caso contrário, confirmação `MARKETING_OPT_OUT_REPLY` enviada com `bypassAiGuard` (resposta obrigatória de política, determinística, não disputa o atendimento nem perturba o estado da conversa).
- `apps/web/src/lib/whatsapp/marketing-opt-out.ts` — `detectOptOutRequest` corrigido para casar a **palavra isolada** ("pare"/"sair"/"stop", quebrando por não-letras): o regex antigo tratava "me **pareça** confirmar" como opt-out (o "Ç" não é A-Z).

### B2. Nenhuma validação do template na Meta — **ALTO**
**Problema:** a campanha podia ser agendada com template inexistente, pendente de análise, pausado/desabilitado, de categoria UTILITY/AUTHENTICATION ou com formato diferente do preenchido — a Meta rejeitaria na hora H, e categoria incompatível com conteúdo de oferta viola a política de uso das categorias.
**Correção (fail-closed, em duas camadas):**
- `apps/web/src/lib/whatsapp/graph.ts` — `getMessageTemplates()` (GET `/{waba_id}/message_templates` com parsing defensivo).
- `apps/web/src/lib/whatsapp/template-validation.ts` (novo) — `validateMarketingTemplate()`: exige `APPROVED` + categoria `MARKETING` + exatamente 1 componente BODY com 1 parâmetro de texto e nenhum outro componente parametrizado; motivos honestos em pt-BR ("ainda em análise", "pausado por baixa qualidade"…). **Nunca** simula aprovação.
- `apps/web/src/lib/whatsapp/campaign-core.ts` — passo 3b: pré-validação **no envio** (autoritativa, por conexão WABA, com o token descriptografado); sem conexão utilizável → gate retryável `TEMPLATE_INVALIDO` (o dono pode aprovar o template entre tentativas) com o motivo real.
- `apps/web/src/lib/whatsapp/campaigns-server.ts` — passo 5b: validação no **agendamento** (UX: erro amigável antes de criar a campanha); falha de rede no probe vira aviso (o gate do envio continua cobrindo).

### B3. Sem gate de consentimento no caminho real de envio — **ALTO (LGPD + Meta)**
**Problema:** `consentedAt` era exigido na interface, mas o core de envio não verificava — uma linha importada sem consentimento era enviada (marketing exige consentimento prévio do destinatário, LGPD e Business Messaging Policy).
**Correção:** `campaign-core.ts` — por destinatário: sem `consentedAt` → `FAILED` `SEM_CONSENTIMENTO` no relatório e **nunca** chega ao Graph; corrigida também a contagem `failed` do resultado (antes o relatório marcava FAILED sem contar).

### B4. Telefone sem validação de wa_id — **MÉDIO**
**Problema:** leads manuais/importados sem DDI (ex.: "99999-9999") eram enviados como estivessem — um número sem código do país pode alcançar **outro** número no mundo.
**Correção:** `campaign-core.ts` — `normalizePhoneDigits` + regex de wa_id válido (`^[1-9]\d{7,14}$`) → `TELEFONE_INVALIDO` sem chamada ao Graph. Snapshot do destinatário normalizado também no agendamento.

### B5. Opt-out nativo da Meta (erro 131050) não tratado — **ALTO**
**Problema:** contato que pediu descadastro direto no WhatsApp (bloqueio de marketing nativo) recebia erro sistêmico → retry → nova tentativa contra a vontade do cliente.
**Correção:** `campaign-core.ts` — 131050 → `registerWhatsAppOptOut` + destinatário `OPTED_OUT`, sem insistir. O opt-out local filtra todas as campanhas futuras do tenant (hash sha256 do telefone, por tenant — nunca global).

### B6. Erro por destinatário derrubava a campanha inteira — **ALTO**
**Problema:** qualquer erro 4xx do Graph (ex.: 131047 fora da janela) era lançado como sistêmico; o retry do job reenviaria do zero, e a campanha morria por causa de UM destinatário inválido.
**Correção:** `graph.ts` — `WhatsAppGraphApiError` ganhou `code` numérico (lido de `error.code`, com fallback de extração `(#\d{5,6})` do texto, pois a Meta nem sempre manda o campo); `campaign-core.ts` — classificação por code (contrato estável da Cloud API, não por status HTTP): 131030/131048 → fallback para a próxima conexão; 131050 → opt-out (B5); 131047/131026/131049/131021 → erro **por destinatário** no relatório e a campanha continua; 429/5xx/401/rede → retry sistêmico com checkpoint (retoma só os PENDING, sem duplicar).

### B7. Relatório mostrava "Enviada" mesmo com falha de entrega — **MÉDIO**
**Problema:** "entregue" era o HTTP 200 do Graph (aceito), ignorando o `failed` do webhook de statuses — a Meta aceita, mas pode não entregar.
**Correção:** migração aditiva `20261014014303_campaign_recipient_message_id` (`messageId` + índice) gravada no envio; `status-core.ts` — `failed` da Meta rebaixa o destinatário `SENT → FAILED ENTREGA_FALHOU` (monotônico: delivered posterior não revive). Aplicada no dev (`migrate status`: up to date).

### B8. Versão do Graph API fixa no código — **BAIXO**
**Correção:** `WHATSAPP_GRAPH_VERSION` com override por env (`v23.0` default — ainda dentro da janela de suporte da Meta, ~até fim de 2027; atual para v26.0 quando o dono autorizar).

### Preservação e segurança
- Tokens: AES-256-GCM (`decryptSecret`), nunca logados; erros da Meta sanitizados (token ecoado em 401 vira `[token]`). Telefones em opt-out: sha256. Nenhum teste encosta em `graph.facebook.com` (fetch sempre mockado).
- Alterações pré-existentes preservadas (script `ai-usage-cost.ts`, `custo-deepseek-por-plano.*`, `packages/database/package.json`).
- Novos rótulos no painel (`labels.ts`): `TEMPLATE_INVALIDO`, `SEM_CONSENTIMENTO`, `TELEFONE_INVALIDO`, `NAO_ENTREGAVEL`, `ENVIO_RETIDO`, `ENTREGA_FALHOU`.

---

## C. Testes executados

**Suíte completa (Vitest, 3 projetos): 998/998 verdes em 97 arquivos** (baseline antes das correções: 968). Typecheck: 5/5 tasks sem erros. Lint: 0 erros (3 warnings pré-existentes de `<img>` em arquivos fora do escopo).

Testes novos/atualizados (30):

| Arquivo | Testes | Cobre |
|---|---|---|
| `template-validation.test.ts` (novo) | 13 | APPROVED/MARKETING/1×{{1}} ok; PENDING/PAUSED/DISABLED/REJECTED com motivo honesto; UTILITY/AUTHENTICATION; 0 e 2 parâmetros; header parametrizado; components malformado |
| `graph.test.ts` | +3 | `error.code` numérico; extração `(#131030)` do texto; `code: null` honesto |
| `campaign-core.integration.test.ts` | +6 (e 2 atualizados) | **SEM_CONSENTIMENTO** (nunca chega ao Graph); **TELEFONE_INVALIDO** sem DDI/não numérico; **131050 → OPTED_OUT + opt-out registrado**; **131047 por destinatário sem derrubar a campanha**; **gate TEMPLATE_INVALIDO** (PENDING → motivo "ainda em análise", zero POSTs; idioma errado → "não encontrado") + `failCampaignExhausted`; preflight aprovado envia template (stub do GET `message_templates`) |
| `status-core.integration.test.ts` | +3 | `failed` → destinatário `FAILED ENTREGA_FALHOU`; monotônico (delivered posterior não revive); wamid sem destinatário não encosta |
| `reply-core.integration.test.ts` (novo) | 5 | opt-out em **HUMAN_ACTIVE** e **AWAITING_HUMAN** (registra + confirma, estado preservado, sem LLM); conversa **apagada** → registra sem responder; mensagem normal em HUMAN_ACTIVE → `skip:human-active` sem efeito; **"pareça" NÃO é opt-out** |

Já cobertos pela suíte existente (reverificados): janela de 24h, opt-out local pré-envio, checkpoint/retry sem duplicar, claim atômico, fallback #131030 entre conexões, sanitização de token em erros, isolamento por tenant.

**Não executado (e não será sem autorização):** teste real contra a Meta (envio para número de teste), verificação de templates em conta WABA real, campanhas de produção.

---

## D. Conformidade com a Meta

Verificada contra a documentação pública oficial (fontes abaixo). **Não** validada em conta Meta real (pendência E1).

| # | Ponto da política | Situação |
|---|---|---|
| 1 | Plataforma oficial (Cloud API / Graph, sem métodos não oficiais) | ✅ conforme — fetch direto na Graph API, sem SDKs paralelos |
| 2 | Templates aprovados na Meta | ✅ **corrigido** — gate fail-closed APPROVED no agendamento E no envio (B2) |
| 3 | Categoria do template = MARKETING (conteúdo de oferta) | ✅ **corrigido** — UTILITY/AUTHENTICATION rejeitados com motivo (B2) |
| 4 | Consentimento registrado antes do envio | ✅ **corrigido** — gate no caminho real de envio (B3) |
| 5 | Opt-out / suppression list (keyword + nativo) | ✅ **corrigido** — keyword em qualquer estado (B1) + 131050 (B5) + sha256 por tenant |
| 6 | Regra da janela de 24h (sem template: só inbound recente) | ✅ conforme — mapa de janela por contato; 131047 como erro por destinatário |
| 7 | Template: nome, idioma e parâmetros casam com o modelo aprovado | ✅ **corrigido** — nome+idioma exatos + formato 1×{{1}} validado antes do envio |
| 8 | Validação de telefone/link/parâmetro | ✅ **corrigido** — wa_id com DDI; parâmetro único do body preenchido pelo sistema |
| 9 | Prevenção de duplicidade / frequência / limites | ✅ conforme — claim atômico + jobId por campanha + checkpoint PENDING (retry nunca reenvia SENT) + pacing ~300ms; limites de frequência por plano ficam com o produto (decisão de negócio — E4) |
| 10 | Políticas de conteúdo | ✅ conforme — conteúdo vem do dono do tenant; sem envio automático sem autorização |
| 11 | Erros/rejeições/webhooks tratados | ✅ **corrigido** — classificação por code (B6), webhook de statuses com entrega real (B7), assinatura HMAC-SHA256 do webhook (pré-existente) |
| 12 | Proteção de token/credenciais/PII | ✅ conforme — AES-256-GCM, sanitização de erros, opt-out com sha256, testes sem credenciais reais |
| 13 | Controle de acesso | ✅ conforme — multi-tenant com isolamento testado (suíte security), anti-IDOR no reply-core |
| 14 | Limites de qualidade da conta (mensagens/sessões) | ⚠️ sem ação — não temos acesso à conta Meta para medir; monitorável via webhook/console (E5) |

**Fontes (docs oficiais, acessadas em out/2026):** Cloud API — Error Codes (`developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes`: 130429/131021/131026/131030/131047/131048/131049/131050/1320xx…); Messaging windows & marketing templates (`developers.facebook.com/docs/whatsapp/cloud-api/guides/marketing-messages`); Business Messaging Policy (consentimento prévio para marketing e obrigação de honrar opt-out — `developers.facebook.com/terms/business-messaging`); Graph API versioning (janela de suporte de ~2 anos por versão; v23.0 suportada até ~final de 2027, versão atual v26.0).

---

## E. Pendências

1. **Teste real contra a Meta** — enviar mensagens para o número de teste da conta WABA com as credenciais do dono (token + phone_number_id), distinguindo "aceito pela API" (HTTP 200 + wamid) de "entregue/lido" (webhook `delivered`/`read`). Exige autorização e credenciais — não feito.
2. **Templates reais** — conferir no Gerenciador de WhatsApp que os templates usados nas campanhas estão APPROVED/MARKETING no idioma exato configurado; aprovar o que estiver pendente.
3. **Migração em produção (VPS)** — aplicar a migração aditiva `campaign_recipient_message_id` no banco de produção e publicar o deploy (aplicada apenas no dev até o momento).
4. **Frequência/limites por plano** — decisão de negócio do dono sobre teto de campanhas/mensagens por tenant (o código já respeita os limites do plano no agendamento; o valor é decisão comercial).
5. **Qualidade da conta (Meta)** — acompanhar métricas de qualidade (read rate, block rate) no console da Meta após o piloto.
6. **Atualização da versão do Graph** — v23.0 está na janela de suporte; migrar para v26.0 com testes quando o dono autorizar (override por env já disponível).

---

## F. Conclusão

**Apto para testes controlados (piloto limitado).**

O caminho de envio agora aplica, no código e coberto por testes automatizados, os gates que faltavam: template aprovado/compatível validado na Meta, consentimento por destinatário, opt-out em qualquer estado (keyword + nativo), telefone válido com DDI, erros por destinatário sem derrubar a campanha e entrega real (não "HTTP 200 = entregue"). Nenhuma mensagem real foi enviada durante a auditoria e nada foi afirmado sobre contas Meta reais sem evidência.

O passo seguinte recomendado é o piloto: aplicar a migração na VPS, publicar o deploy (E3), conferir os templates reais (E2) e disparar UMA campanha controlada para o número de teste da conta (E1) — observando os statuses do webhook antes de qualquer campanha para contatos reais.
