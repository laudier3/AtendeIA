# Globo 3D giratório + contador de conexões — relatório (nov/2026)

**Escopo:** dois elementos visuais ADICIONAIS na identidade atual do SmartAtende (sem redesign): um globo tecnológico giratório atrás do conteúdo, integrado ao fundo existente, e um contador animado de conexões com o número REAL de conexões WhatsApp ativas. Nenhum componente existente foi substituído, nenhuma cor/tema/layout/funcionalidade alterada.

## 1. O que foi criado

- **`apps/web/src/components/shared/tech-globe.tsx`** (novo, client) — globo em **canvas 2D puro (zero dependências novas)**: wireframe de latitude/longitude, órbitas circulares inclinadas, satélites percorrendo as órbitas e 64 pontos luminosos de conexão (esfera de Fibonacci, determinística). Giro contínuo e suave via `requestAnimationFrame`; hemisfério de trás desenhado com alpha menor (profundidade sem esconder o fundo).
  - **Cores da marca**: verde `--primary` + azul-céu dos brilhos do BackgroundFx, com paleta própria por tema (claro/escuro) — o canvas não consome vars oklch; o componente assina o MESMO store do ThemeToggle (`smartatende:themechange`) e repinta ao alternar o tema.
  - **Transparente por dentro** (spec): preenchimento com gradiente de alpha máx. 0,07; linhas (0,22–0,30) e pontos mais visíveis que o interior; halo suave ao redor.
  - `prefers-reduced-motion`: frame estático único, sem loop (verificado por hash de pixels — idêntico entre t+1s e t+3s).
  - Responsivo: desktop atrás da coluna do hero (mockup do phone); mobile centralizado no topo com diâmetro ~90% da largura (sem vazar da viewport); DPR limitado a 2; canvas para de desenhar quando a aba fica oculta (rAF).
  - `pointer-events: none` + `aria-hidden` — nunca bloqueia cliques (provado no e2e clicando no CTA através dele).

- **`apps/web/src/components/landing/connections-counter.tsx`** (novo, client) — contador com ponto pulsante (mesmo padrão `animate-ping` da pílula do hero), número em `tabular-nums` (largura estável — a animação nunca desloca o layout), animação ease-out de 1,2 s apenas na EXIBIÇÃO, plural pt-BR ("1 conexão ativa" / "N conexões ativas") e `prefers-reduced-motion` mostrando o valor final direto (derivado no render, sem setState síncrono no efeito — regra `react-hooks/set-state-in-effect`).

- **`apps/web/src/lib/active-connections.ts`** (novo, server-only) — `countActiveWhatsAppConnections()`: número REAL do banco = `WhatsAppConnection.status = ACTIVE` (Meta, webhook verificado) + `EvolutionInstance.state = CONNECTED` (sessão Baileys open). Agregado global sem PII; `cache()` do React (uma leitura por request — a landing já é force-dynamic). **Nunca inventa número.**

- **`apps/web/src/lib/reduced-motion.ts`** (novo) — store do media query para `useSyncExternalStore` (snapshot de servidor fixo `false`, mesmo padrão do tema).

- **`apps/web/src/lib/connection-label.ts`** + **`connection-label.test.ts`** (novos) — plural pt-BR isolado e testado.

- **`tests/e2e/specs/tech-globe.spec.ts`** (novo) — presença do contador com número + rótulo, canvas único decorativo com `pointer-events: none`, clique no CTA através do globo funciona, e `reduced-motion` (página saudável com o globo).

## 2. O que foi modificado (só inserções)

- **`apps/web/src/components/shared/background-fx.tsx`** — `<TechGlobe />` como camada extra do MESMO fundo fixo (`-z-10`, `overflow-hidden`); grade, brilhos e blobs intactos. Vale automaticamente para a landing e páginas de auth (login/registrar) que já usam o BackgroundFx.
- **`apps/web/src/app/page.tsx`** — landing: `countActiveWhatsAppConnections()` no `Promise.all` já existente (mais uma query barata, sem chamada nova do client) + `<ConnectionsCounter value={activeConnections} />` inserido no hero, entre os CTAs e a lista de benefícios. Nenhum texto, botão, card ou seção alterados.

Nenhuma migração, nenhuma dependência nova, nenhuma rota nova, nenhuma lógica de negócio tocada.

## 3. Preservação da identidade (regra final do pedido)

- Tema, cores, layout, header, botões, formulários, cards, dashboards, textos e navegação: **intactos** — as únicas mudanças em arquivos existentes são a inserção de 1 componente no fundo e 1 no hero (dif: +2 linhas em cada, nada removido).
- Verificações: lint/typecheck limpos, build de produção OK, suíte unit completa verde, e2e de landing/theme/auth/mobile verdes — inclusive o spec `mobile.spec.ts` que exige **zero rolagem horizontal** em 390 px e 768 px com o globo presente.

## 4. Resultados REAIS

| Camada | Resultado |
|---|---|
| Vitest (unit) | **664/664 verdes** (inclui o novo `connection-label.test.ts`) |
| Typecheck (apps/web) | 0 erros |
| Lint (arquivos alterados) | 0 erros |
| Build (`next build`) | OK |
| E2E (landing + tech-globe + theme + auth + mobile) | **19 passed, 1 skipped, 0 failed** |
| Probe de pixels (canvas) | desktop 1440×900: 438.881 px pintados, ~147 mil verdes; mobile 390×844: 209.876 px; animação muda entre t+1s e t+3s; reduced-motion idêntico |
| Contador em produção | número REAL do banco de produção (2 conexões ativas na data do deploy) |

## 5. Gotchas do processo (para a próxima vez)

- **`docker compose -f` explícito DESLIGA o auto-load do override** — rodar `docker compose -f infra/docker/docker-compose.yml up` (sem `-f ...override.yml`) ignora o `docker-compose.override.yml` de produção (senha do postgres + DATABASE_URL reais). Resultado do incidente de deploy deste relatório: postgres recriado com `POSTGRES_PASSWORD=smartatende` (default do arquivo base), migrate/web/worker tentando autenticar com a senha errada → migrate P1000 + web fora do ar (o VOLUME de dados ficou intacto; a senha real continua no data dir). O comando certo (igual ao deploy.sh): `docker compose -f infra/docker/docker-compose.yml -f infra/docker/docker-compose.override.yml up -d --build web worker migrate`.
- **Nunca recompilar `.next` por baixo de um `next start` vivo** — o servidor antigo passa a servir chunks inconsistentes (hidratação falha silenciosamente: efeitos não rodam, canvas fica 300×150, 500 em recursos). Matar o `npm run start` não mata o filho `next-server`; matar o PID que escuta a porta sim.
- `noUncheckedIndexedAccess` está ligado — indexação de array devolve `T | undefined` (a polilinha do globo usa laço fechado com fallback em vez de `points[i]`).
- React 19 + eslint: `setState` síncrono no corpo do efeito é erro (`react-hooks/set-state-in-effect`) — para reduced-motion o valor é DERIVADO no render via `useSyncExternalStore` do media query.
