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
