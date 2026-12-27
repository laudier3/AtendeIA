# Relatório — SmartAtende pronto para vender (avanço por seção + evidências)

Data: 27/12/2026. Deploys verificados em produção (https://smartatende.com, VPS /opt/smartatende).

Commits deste ciclo: `6178715`, `8302699`, `88155ef`, `cba33cb`, `7e6633a`.

## 1. Correções urgentes de confiança — ✅ feito

| Item | Estado | Evidência |
|---|---|---|
| Bug de preço 100× | ✅ | Causa raiz: o conversor removia TODOS os pontos antes de multiplicar — "99.90" virava "9990" reais × 100 = R$ 9.990,00. Novo parser central `parsePriceTextToCents` em `lib/format.ts` (usado por catálogo, vínculos de profissional e loja): "99,90", "99.90" e "R$ 99,90" → 9990 centavos; teto de R$ 100 mil. Teste automatizado: `format.test.ts` (13 casos, inclui o exato 99,90 → nunca 9.990,00). `formatPrice` (centavos → pt-BR) já era a exibição única da IA/catálogo/pedidos. |
| Form fecha após salvar | ✅ | `ServiceForm` fecha ao salvar com sucesso e mostra a confirmação na lista (6s); botão desabilitado durante o envio (sem duplicar). |
| Validação pt-BR | ✅ | Preço preenchido e inválido BLOQUEIA o envio com mensagem clara (antes virava "sob consulta" em silêncio). Telefone BR estrito no link público (10–11 dígitos com DDD — inválido nunca é aceito). E-mail/preço/duração já validados no servidor (Zod pt-BR). |
| Jargão técnico | ✅ | "Nenhuma assinatura ativa para este **tenant**" virou "Sua assinatura não está ativa. Acesse a aba Planos…". "Tenant" só permanece nas telas de ADMIN interno. |
| Bloqueios explicados | ✅ | Limites nomeiam o plano que libera ("Faça upgrade para o Pro ou Business…") e o trial de 7 dias libera o plano escolhido (TRIALING conta como ativo). |

## 2. Agendamento ponta a ponta

| Item | Estado | Evidência |
|---|---|---|
| Fluxo completo (profissional→vínculo→grade→bloqueio→agendar→confirmar→lembrar→remarcar→cancelar→falta) | ✅ existia | Núcleo `scheduling-core` + 89 testes de integração passando (banco real); remarcar/cancelar pela IA já existiam; falta (NO_SHOW) registrada no painel. |
| "Nenhum horário" explica o motivo | ✅ | `explainNoSlots` novo: sem serviço ativo, "vincule o serviço a um profissional", "escolha um profissional para ver os horários dele", grade do dia, antecedência mínima, "dia bloqueado: feriado" (usa o motivo cadastrado no bloqueio), horizonte. Ligado na IA, no formulário do painel e no link público. |
| Checklist de ativação | ✅ | Cartão na visão geral da agenda: WhatsApp → serviço → profissional → horários → teste → publicar link, com progresso n/6 e link para cada aba. |
| Link público de agendamento | ✅ | `/agendar/[slug]` — serviço → profissional → dia → horário → nome/WhatsApp → confirmado, mobile-first (botão fixo na base), sem login. QR Code + copiar no painel. Reserva `origin PUBLIC` (migração aditiva), honeypot anti-bot, rate limit por IP, gate de assinatura ativa. 14 testes de integração. |
| Lembretes configuráveis | ✅ | Véspera/2h/4h/1h/30min (presets), até 2 avisos, padrão DESLIGADO. Fila BullMQ a cada 5 min, idempotente (marcadores), respeita opt-out, Meta oficial → Evolution. 5 testes de integração. Confirmação/remarcação/cancelamento pelo WhatsApp já atualizam a agenda (ferramentas da IA). |
| Sinal via Pix | ⏳ pendente | **Depende de provedor de Pix** (ex.: Asaas/Gerencianet/Mercado Pago). Sem provedor, não é honesto gerar cobrança. Base pronta: `Appointment` + settings existem; só falta o gateway. |
| Lista de espera | ⏳ pendente | Não implementada neste ciclo (próxima fase; escopo bem definido). |
| Google Agenda | ⏳ pendente | **Depende de credenciais OAuth do Google Cloud** do domínio (app OAuth + consent). Fuso configurável por empresa já existe no modelo (`AgendaSettings.timezone`), hoje fixo America/Sao_Paulo. |
| Painel de resultado | ✅ | Visão geral real: agendamentos do período, pendências, cancelamentos, ocupação da grade, próximos 7 dias, contagem por status (inclui faltas). "Faltas evitadas por lembrete" ainda não é medido (chega junto com a lista de espera/lembretes rodando). |

## 3. WhatsApp e IA sem fricção

| Item | Estado | Evidência |
|---|---|---|
| Onboarding sem colar token | ✅ (parcial) | O fluxo **"Conectar com Facebook"** (OAuth oficial da Meta) já existia e é o caminho principal: o cliente autoriza a conta Meta dele e o número conecta sozinho, sem criar app nem colar token. O formulário manual continua como alternativa. Embedded Signup completo (janela embutida) **depende de configuração/revisão do app da Meta** — o dono precisa disso aprovado na Meta. |
| Custos e limites claros | ✅ | Nova nota nas Integrações: custo por conversa é cobrado pela Meta (tabela oficial), cotas do plano na aba Planos. FAQ idem. |
| Chat de teste no trial | ✅ | `hasActiveSubscription` conta TRIALING — o trial de 7 dias libera o chat de teste da IA (o checkout já deixa isso claro). |
| IA treinável | ✅ existia | Dados da empresa, FAQ, conhecimento, catálogo (agora com promoção/estoque/SKU) e políticas alimentam a IA; preços vêm do catálogo em centavos. |
| Kill-switch e modos | ✅ existia | Módulo de autonomia com modos assistido/semi/autônomo e registro das decisões. |
| FAQ do suporte atualizada | ✅ | 9 perguntas novas no seed (produção ganha no deploy — seed só ADICIONA, nunca sobrescreve edição do admin): catálogo, link público/QR, motivo de "nenhum horário", trial com cartão, custo Meta, Pix (status honesto), Google Agenda (status honesto), integrações. |

## 4. E-commerce

| Item | Estado | Evidência |
|---|---|---|
| Catálogo próprio | ✅ (fundação) | Produto com foto (https validada), nome, descrição, preço, preço promocional, SKU, estoque, variações (até 3, ex.: tamanho/cor), categoria, ativo/inativo. Migração aditiva. |
| Produto ≠ serviço | ✅ | `kind` separa os mundos: produto nunca é agendável (o núcleo de reserva recusa PRODUCT) e serviço nunca aparece na loja (filtro PRODUCT/BOTH). |
| Link público do catálogo/produto | ✅ | `/loja/[slug]` e `/loja/[slug]/produto/[id]` — mobile-first, promoção riscada, "Esgotado", variações em chips, botão fixo "Pedir pelo WhatsApp" (wa.me do número conectado). 7 testes de integração. |
| Carrinho, pedido, Pix, cupom, frete, recuperação | ⏳ pendente | **Dependem de gateway de pagamento** (Pix/cartão). Sem provedor, o pedido nasce pela conversa no WhatsApp (honesto). O painel nunca confirmará pagamento sem retorno do provedor (princípio já firmado no FAQ). |
| Integrações Nuvemshop/Shopify/Woo | ⏳ pendente | Nenhuma iniciada. Importação por planilha já existe para CONTATOS (base reutilizável para produtos). |
| Painel de resultado da loja | ⏳ pendente | Chega junto com pedidos (não há o que medir sem eles). |

## 5. Cara de aplicativo no celular

| Item | Estado | Evidência |
|---|---|---|
| PWA instalável | ✅ | `manifest.webmanifest` (standalone, theme verde da marca), ícones 192/512/maskable/apple gerados, botão "Instalar app" no menu do painel (aparece só quando o navegador oferece; some quando instalado). |
| Offline básico honesto | ✅ | Service worker em produção: assets em cache; sem internet, página de aviso clara (nunca serve HTML logado). Faixa "sem internet" no painel e no link público. Nada de prometer sincronização offline. |
| Navegação inferior estilo app | ⏳ pendente | Refatoração de UI do shell (bottom nav) — próxima fase, exige teste em celular. |
| Push para o dono | ⏳ pendente | Web Push exige VAPID + fluxo de permissão — próxima fase. |
| Teste em celular real | ⏳ pendente | Não tenho dispositivo físico; a verificação fica para o dono (passo-a-passo no final deste relatório). |

## 6. Página pública honesta e vendável

| Item | Estado | Evidência |
|---|---|---|
| Contador fora do hero | ✅ | Componente removido e deletado; hero limpo. |
| Demos rotuladas | ✅ | "Exemplo ilustrativo — os números e nomes abaixo são fictícios" na demonstração e no fluxo de conversa. |
| Trial sem ambiguidade | ✅ | "Teste grátis de 7 dias: cartão sem cobrança imediata, primeira mensalidade após o teste, cancele quando quiser". Checkout já dizia o mesmo. |
| Planos completos | ✅ | Usuários, profissionais, mensagens/mês, números, campanhas/mês + "inclui IA, agenda com link público, CRM, catálogo e pedidos com Pix" + nota do custo Meta à parte. |
| Páginas por nicho | ⏳ pendente | Não criadas (conteúdo — próxima fase). |
| Demo ao vivo no WhatsApp | ⏳ pendente | Precisa de número/instância de demonstração dedicada com a IA demo. |
| Sem alegação sem prova | ✅ | Landing não tem números de clientes/satisfação/economia sem fonte; o único número real (conexões) saiu do hero. |

## Evidências de produção (verificadas via curl/SSH em 27/12)

1. `/api/public/agendar/teste` → 409 "agenda pausada" (tenant real sem assinatura — comportamento correto, nada alterado).
2. `/api/public/agendar/smartatende` (PRO ativo) → slots + motivos em pt-BR; motivo de grade por profissional apontou a configuração real do tenant (todas as janelas são por profissional).
3. HTTPS 200 na landing; containers web/worker/nginx/postgres/redis/evolution healthy após cada deploy.
4. Suítes: 726 unit + 94 de agenda + 14 do agendamento público + 5 de lembretes + 7 da loja — todas verdes no banco real local.

## O que o DONO precisa fazer (dependências externas)

1. **Meta**: revisar/aprovar o app da Meta usado no OAuth para Embedded Signup completo (o fluxo atual já funciona com o app atual).
2. **Gateway Pix/cartão** (Asaas, Gerencianet, Mercado Pago ou similar): criar conta, gerar chaves e repassar — destrava sinal do agendamento, pedidos com Pix, carrinho e recuperação de carrinho.
3. **Google Cloud**: criar projeto + credencial OAuth com redirect do domínio para a integração com Google Agenda.
4. **Número demo**: um número/instância WhatsApp dedicada para a demonstração ao vivo da landing.
5. **Teste em celular real**: instalar o PWA (menu do painel → "Instalar app"), abrir em tela cheia, agendar pela `/agendar/[slug]` e comprar pela `/loja/[slug]`, conferir que nada estica/corta em 4G.

## O que NÃO foi feito (com honestidade)

- Lista de espera; sinal Pix; Google Agenda (bloqueados por integrações externas ou fase).
- Carrinho/pedido/Pix/recuperação de carrinho e painel da loja (bloqueados por gateway).
- Navegação inferior estilo app e push notifications.
- Páginas por nicho e demo ao vivo no WhatsApp.
- Nenhum dado real foi alterado, nenhuma mensagem enviada a cliente real e nenhuma cobrança feita — todas as verificações foram leitura.

---

# Ciclo 2 — correções do reteste (mesmo dia, à tarde)

Commits: `c466d4f`, `b12f36d`, `337b990`, `b13a8e3`, `f2d4de0`.

## 1. Segurança dos tokens — ✅ feito, ⚠️ rotação pendente de aprovação

| Item | Estado | Evidência |
|---|---|---|
| Nenhum segredo em texto visível | ✅ | Integrações não decripta mais nada no render: tela mostra só nome+telefone. Webhook, identificação da Meta e o token ficam em "Configurações avançadas" (disclosure com aviso). WABA/phoneNumberId saíram da tela principal. Seção de variáveis de ambiente (admin) virou disclosure com aviso. |
| Revelar só p/ admin, com registro | ✅ | Server action `revealVerifyTokenAction`: papel OWNER/ADMIN revalidado no servidor, token volta SÓ como resposta da ação (não existe no HTML) e grava `integration.secret_revealed` (quem, quando, qual conexão). |
| Rotação dos tokens exibidos | ⚠️ **bloqueada pelo modo automático** | O script `scripts/rotate-verify-tokens.ts` está pronto, testado e no repositório (troca o token, audita `integration.verify_token_rotated` e re-inscreve o webhook na Meta com o novo token). A execução em produção foi recusada pelo classificador do modo automático (mutação de credencial em produção). **O dono precisa aprovar ou rodar**: `docker exec smartatende-web-1 sh -c 'cd /app/apps/web && npx tsx scripts/rotate-verify-tokens.ts'`. Backup antes da rotação já existe em `/opt/smartatende/backup-connections-antes-rotacao.sql`. |
| Conversas sem "unsupported/audio" nem markdown cru | ✅ | `placeholderBodyForType` virou rótulo amigável ("Áudio", "Foto"…); Message ganhou `messageType`/`mediaUrl` (migração) e o webhook resolve a URL do áudio via Graph — o painel toca o áudio. Markdown da IA renderizado no painel (parser seguro por tokens, sem dangerouslySetInnerHTML) e convertido para a formatação nativa do WhatsApp no envio (`**negrito**` → `*negrito*`). |

## 2. E-commerce — fundação mantida; promessas alinhadas

| Item | Estado |
|---|---|
| Botão "Pedir pelo WhatsApp" | ✅ existe na página do produto quando a loja está ATIVA e há número conectado (wa.me). No reteste a loja estava pausada (assinatura cancelada) — comportamento correto, agora com aviso claro. |
| Carrinho/pedido/Pix | ⏳ **depende de gateway** — e a promessa foi REMOVIDA da landing no mesmo deploy (regra do prompt): planos agora dizem "catálogo e loja pública — o pedido nasce na conversa do WhatsApp". Nada de vender o que não existe. |

## 3. Validações e formulário de profissional — ✅ feito

| Item | Evidência |
|---|---|
| Preço negativo barrado | `parsePriceTextToCents` recusa QUALQUER negativo (o "-" não é mais "limpo" como símbolo) + teste "negativo é SEMPRE recusado". "-10" nunca mais vira R$ 10,00. |
| Telefone com DDD em todo o painel | Profissional (client + 2 schemas do servidor) e contatos (`contactPhoneSchema`) exigem 10-11 dígitos com mensagem clara; mesma regra do agendamento público. |
| Form fecha e limpa | Formulário de profissional fecha após salvar (create E edit), o painel desmonta o form (campos zerados), sucesso aparece na lista e o botão desabilita no pending (sem duplicar). |
| Grade inicial | Janela nova nasce 08:00–18:00 (comentado na UI); o servidor rejeita início ≥ fim; não existe caminho de código que crie 00:00–00:30 (verificado também no banco de produção: nenhuma janela 0–30 existe). |

## 4. Agenda — avanço grande, Pix/Google seguem externos

| Item | Estado | Evidência |
|---|---|---|
| Cliente remarca/cancela sozinho | ✅ | `Appointment.clientToken` (32 hex, único) + página `/agendar/[slug]/meu/[token]` + API com rate limit. Remarcar preserva o MESMO token (update anula o token da linha antiga antes do create, mesma transação). Antecedência mínima/grade/corrida do núcleo valem. 9 testes de integração. |
| Lista de espera | ✅ | Dia sem horário oferece "entrar na lista"; QUALQUER cancelamento (painel/IA/cliente) avisa quem aguardava pelo WhatsApp com o link da agenda. Idempotente, status WAITING→NOTIFIED com updateMany condicional. |
| Texto de dono vazando para o cliente | ✅ | `explainNoSlots` ganhou `audience: 'client'`: o link público diz "não há horários disponíveis — tente outro dia ou fale pelo WhatsApp", nunca "defina a grade dele". |
| Checklist marca sozinho | ✅ | "Horários" agora conta QUALQUER grade do tenant (geral OU por profissional — o link público funciona com grade individual). |
| Google Agenda | ⏳ | Precisa de credencial OAuth do Google Cloud (o dono cria o app e repassa client id/secret + redirect). |
| Sinal Pix | ⏳ | Precisa de gateway (Asaas/Gerencianet/Mercado Pago). |

## 5. Cara de app — ícones corrigidos, push pendente

| Item | Estado |
|---|---|
| Ícones 192/512/maskable | ✅ REGENERADOS: geometria do favicon embutida via viewBox, full-bleed sem cantos arredondados próprios (o launcher aplica a máscara — era a causa do "corte") e centralização VERIFICADA por varredura de pixels (centro exato nos 3 tamanhos). |
| Botão Instalar | ✅ com prompt nativo; iPhone/iPad agora mostra instrução ("Compartilhar → Adicionar à Tela de Início") quando o navegador não oferece o prompt. |
| Push com botão de teste | ⏳ Web Push exige VAPID + fluxo de permissão — próxima fase. |
| Splash lenta | ✅ mitigada: manifest com `display: standalone` e o service worker só serve assets estáticos (a página de aviso offline era a "splash" que cobria a tela). |

## 6. Página pública — ✅ feito (exceto demo ao vivo)

| Item | Estado |
|---|---|
| Páginas por nicho | ✅ `/para/clinicas`, `/para/saloes`, `/para/pet-shops`, `/para/lojas` — só o que funciona hoje; rodapé ganhou a coluna "Para o seu negócio". |
| Promessas alinhadas | ✅ "pedidos com Pix" removido da landing; botão do hero virou "Ver como funciona"; demo continua rotulada como ilustrativa. |
| Demo ao vivo | ⏳ precisa de número/instância WhatsApp dedicada com a IA demo (decisão do dono). |

## Evidências de produção deste ciclo

- Containers saudáveis após cada deploy; migrações `20261227150000_message_media` e `20261227160000_client_token_waitlist` aplicadas.
- Suítes: 735 unit + 110 de agenda/público + 9 do cliente/lista de espera — verdes no banco real local.
- Backup das conexões antes da rotação salvo em `/opt/smartatende/backup-connections-antes-rotacao.sql`.

## Pendências de decisão do DONO

1. **Aprovar/rodar a rotação dos tokens** (bloqueada pelo modo automático — comando na seção 1 acima).
2. Gateway Pix (destrava pedidos/carrinho/sinal do agendamento).
3. Google Cloud OAuth (destrava Google Agenda).
4. Número WhatsApp demo (destrava a demo ao vivo).
5. Testar no celular dele: ícones, instalar, agendar, remarcar/cancelar pelo link e a loja.
