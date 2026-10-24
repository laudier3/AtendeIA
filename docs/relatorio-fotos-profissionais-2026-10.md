# Relatório — Fotos dos Profissionais (Link ou Upload)

**Data:** 23/out/2026 · **Commit:** `489009b` · **Escopo:** spec integral do dono — corrigir e implementar as imagens dos profissionais: investigar a causa raiz do link quebrado, duas opções no cadastro/edição (link direto ou upload do dispositivo), validação real de formato/tamanho, storage persistente com isolamento por tenant, exibição em todos os pontos do painel e deploy na VPS.

---

## A. Resumo executivo

**Estado geral:** módulo completo e verde — **1.307 testes vitest (120 arquivos) + 68 e2e** (5 novos do módulo de fotos), typecheck e lint limpos, migração aplicada, deploy na VPS com volume persistente.

**Causa raiz do "link não carrega" (pergunta principal da spec):** o `<img>`, o campo `avatarUrl` no banco e a action estavam TODOS corretos — quem bloqueava era o **CSP do proxy**: `img-src 'self' data:` proibia QUALQUER imagem de host externo. A foto por link de https externo nunca chegava ao navegador. Corrigido com scheme-source restrito a imagens: `img-src 'self' data: https:` (imagem não executa código; `http:` segue bloqueado por mixed content; Referrer-Policy continua estrito). Efeito colateral positivo: prévias OG de links externos (que estavam silenciosamente bloqueadas) agora funcionam.

**Bugs reais encontrados e corrigidos no caminho:**

| # | Problema | Severidade | Estado |
|---|----------|-----------|--------|
| 1 | CSP `img-src 'self' data:` bloqueava toda imagem externa — link de foto do profissional NUNCA carregava (causa raiz da spec) | Alta | ✅ `img-src 'self' data: https:` + teste de regressão no proxy.security |
| 2 | Update por formulários SEM campos de foto (ativar/desativar) zerava o `avatarType` — foto por upload virava "link" quebrado e nunca mais era editável/removível do disco | Alta (perda de dados) | ✅ tipo só acompanha quando a URL vem junto + teste de integração |
| 3 | `path.join(cwd, envAbsoluto)` não respeitava `PROFESSIONAL_PHOTO_UPLOAD_DIR` absoluto — gravação caía num caminho aninhado errado | Média | ✅ corrigido (absoluto entra como está) |
| 4 | Cliente Prisma desatualizado após adicionar `avatarType` — painel dava 500 até o `prisma generate` (e o restart do dev) | Alta (dev) | ✅ regenerado |
| 5 | `photoExtensionOf` duplicada (uma com tipo inexistente) | Baixa | ✅ removida |

---

## B. O que foi entregue

### B.1 Formulário — seção "Foto do profissional" (cadastro e edição)

Duas abas excludentes no mesmo formulário (`professional-photo-field.tsx`):

- **"Usar link da imagem"**: validação de formato (https; http só para localhost de teste; sem usuário/senha na URL; máx. 500 chars), prévia com **prova real no navegador** (`<img>` com onLoad/onError — o servidor NUNCA busca a URL do usuário, zero SSRF), spinner enquanto carrega, mensagens honestas de falha (URL inválida; "esse endereço parece ser uma página, não uma imagem" + dica para upload; "não foi possível carregar a imagem"), substituir e remover.
- **"Enviar imagem do dispositivo"**: escolher → prévia local → "Enviar imagem" com **barra de progresso** (XHR), substituir e remover. Aceita JPG/PNG/WebP até **2 MB** (limite exibido na UI); GIF recusado com mensagem própria (sem suporte a animação).
- **Validação em DUAS camadas**: client (tamanho, type, **magic bytes** via `detectImageType`) e backend (rota de upload revalida tudo; a action revalida o par `avatarUrl`+`avatarType`).
- **Proteção anti-perda**: foto comprometida só muda com intenção explícita; o botão salvar trava enquanto uma foto NOVA está pendente (link não carregado ou arquivo não enviado); link já salvo continua válido mesmo se quebrar (a exibição degrada para iniciais, sem travar a edição de outros campos).

### B.2 Storage persistente (sem Supabase — reuso do padrão local do projeto)

- Arquivos em **`public/uploads/professionals/{tenantId}/{uuid}.{ext}`** — mesmo padrão do avatar-storage (o projeto não tem S3/Cloudinary). Extensão derivada dos **magic bytes**, nunca do input.
- **Isolamento entre empresas**: subdiretório por tenant + nome UUID imprevisível; a extração de fileName valida o formato (regex estrita — path traversal não passa) e **recusa URL de outro tenant** (também na remoção).
- **Ordem anti-perda na substituição/remoção**: grava o novo → atualiza o banco → SÓ ENTÃO apaga o arquivo antigo (falha na remoção é tolerada; órfão inofensivo é aceitável).
- **Persistência em produção**: containers são rebuildados a cada deploy (FS efêmero) — novo volume nomeado `uploads_data` montado em `/app/apps/web/public/uploads` (o Docker povoa volumes vazios com o conteúdo da imagem na 1ª criação; o standalone serve public/ do disco em runtime). Uploads de avatares de usuário, que tinham o MESMO problema de efemeridade, passam a persistir também.
- Upload desvinculado do profissional (o cadastro ainda não existe no momento do upload): a rota grava no diretório do tenant da sessão e devolve a URL; a action valida que a URL é interna DO TENANT. Órfãos de formulários abandonados são aceitos (nome imprevisível + rate limit de 20 uploads/h por tenant).

### B.3 Estrutura de dados (sem duplicar campos)

- Reusa `Professional.avatarUrl` + novo enum **`AvatarType { URL, UPLOAD }`** (`avatarType?`) — uma coluna de origem ao lado da URL existente.
- Migração **20261024011753_professional_avatar_type** com backfill: linhas legadas com `avatarUrl` viram `URL` explicitamente; linhas sem foto ficam `NULL` (o painel lê NULL como URL por compatibilidade).
- Troca de foto **não toca** nome/cargo/serviços/grade (update cirúrgico; coberto por teste).

### B.4 Exibição em todos os pontos relevantes

`ProfessionalAvatar` (novo componente) com **fallback real**: foto não carrega → iniciais em layout organizado (objeto cover, sem ícone quebrado); o estado de falha é amarrado à URL (trocar a foto reabilita sem remontar). Usado em:

| Local | Onde |
|-------|------|
| Cadastro/edição | prévia dentro do widget + foto comprometida |
| Lista de profissionais | cartão de cada profissional |
| Calendário | visão Lista (eventos) + **seletor de profissionais** do formulário de agendamento (avatar ao lado do select, reflete o vínculo hora→funcionário) |
| Tabela de agendamentos | coluna Profissional |
| Detalhe do agendamento | campo Profissional |
| Visão geral | próximos atendimentos |

O canal de IA (WhatsApp) é textual — nenhuma imagem é enviada por lá.

### B.5 Segurança

- URLs validadas/normalizadas; só `https:` (http exclusivo para localhost de teste); sem credenciais embutidas; sem `javascript:`/`data:`.
- **Zero SSRF**: o servidor nunca busca URL fornecida pelo usuário — quem prova que a imagem carrega é o navegador.
- Magic bytes no backend (GIF e disfarces caem); limite de 2 MB no backend; rate limit por tenant; 401 sem sessão; tenant entra no CAMINHO do diretório validado como UUID.
- Nenhuma credencial de storage no client (não há — é disco local).
- CSP: `https:` liberado SÓ em `img-src` (imagem não executa código).

---

## C. Testes

**Vitest: 1.307 verdes (120 arquivos)** — novos:
- `photo-url.test.ts` (10): validação https/http-local, javascript:/data:, credenciais, tamanho, heurística de página.
- `professional-photos.test.ts` (12): gravação UUID+wx, extensão por magic bytes, tenant inválido, extração segura (traversal/outro tenant), remoção idempotente, pareamento url↔tipo.
- `professionals.integration.test.ts` (+2): par gravado e preservado em updates sem campos de foto (regressão do bug #2); substituição/remoção apaga o arquivo antigo SÓ DEPOIS do update.
- `proxy.security.test.ts` (+1): regressão do CSP.

**E2E (Playwright, tenant `agenda-e2e`): 5 novos, todos verdes** — link (inválido → página HTML → prévia real → persistência pós-reload → remover → iniciais), upload (enviar → persistir → substituir → remover com nome/cargo/serviço intactos), **mobile 390×844**, erros (2 MB e GIF no client E no backend via API autenticada, falha de rede simulada com mensagem correta e recuperação), e a foto no seletor/tabela/calendário.

---

## D. Onde as imagens ficam

- **Banco:** `Professional.avatarUrl` (URL externa https ou `/uploads/professionals/{tenantId}/{uuid}.{ext}`) + `Professional.avatarType` (`URL` | `UPLOAD`).
- **Disco:** `apps/web/public/uploads/professionals/{tenantId}/` em dev; em produção o mesmo caminho dentro do container, montado no volume nomeado **`uploads_data`** — sobrevive a rebuilds/deploys.

## E. Deploy na VPS

**Feito em 23/out/2026 via `bash update.sh`** (pull --ff-only de `489009b` + `deploy.sh`) na stack `/opt/smartatende` (65.108.218.52). Verificado em produção:

| Verificação | Resultado |
|-------------|-----------|
| Migração `20261024011753_professional_avatar_type` | ✅ aplicada (`finished_at` preenchido) e enum `AvatarType` criado no banco |
| Volume nomeado `smartatende_uploads_data` | ✅ montado em `/app/apps/web/public/uploads` no container web (sobrevive a rebuilds) |
| CSP em produção | ✅ `img-src 'self' data: https:` no header de todas as respostas (nginx → app) |
| Smoke | ✅ `https://smartatende.com` 200 e `/api/ready` 200; web/worker healthy após o recreate |
| Logs | ✅ sem erros após o rebuild |

**Nota operacional:** como o volume cobre `/app/apps/web/public/uploads` inteiro, avatares de usuário enviados ANTES deste deploy (que viviam no FS efêmero do container) não reaparecem — a persistência vale daqui em diante. Nada a fazer; nenhum dado de profissional foi perdido (fotos por link sempre estiveram no banco).
