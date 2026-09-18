# Login com Google, perfil completo e edição/apagamento de mensagens

Entrega: OAuth próprio "Continuar com Google" sobre a sessão existente, perfil
editável (foto, dados pessoais, dados fiscais, endereço com CEP automático) e
edição/exclusão de mensagens da IA no painel — sempre com a representação
interna separada da verdade do WhatsApp.

## Login com Google (OAuth 2.0 / OIDC, sem Auth.js)

Fluxo:

```
[Continuar com Google] → /api/auth/google/start
  → state CSRF (AES-GCM com AUTH_SECRET, 10 min, mode 'login') → dialog do Google
       → /api/auth/google/callback (o code NUNCA é logado)
            → state → negado? → credenciais → troca do code (POST, secret só no corpo)
            → userinfo (fonte de verdade) → emailVerified? → rate limit (e-mail+IP,
              mesma política do login por senha) → negócio → SESSÃO NORMAL → /painel
```

- **Identificador interno = `sub` do OIDC** (`User.googleId @unique`) — nunca
  apenas o e-mail. O `sub` é estável por conta Google e globalmente único.
- **Não é um segundo sistema de autenticação**: o callback cria a MESMA
  `Session` do login por senha (cookie httpOnly + hash SHA-256 no banco) e o
  `getCurrentUser`/`requireTenantSession` seguem valendo em todo o painel.
- **Sem duplicatas**: usuário pelo `googleId` → login direto; e-mail já
  cadastrado **e confirmado localmente** (`emailVerifiedAt`) → vincula o
  `googleId` e loga; e-mail cadastrado **sem** confirmação local →
  `email-conflict` honesto (anti-hijack: pré-registro de terceiro não captura
  o login).
- **Usuário novo** → transação cria usuário + empresa "Empresa de {nome}"
  (STARTER, papel OWNER) — igual ao cadastro normal; e-mail de boas-vindas
  fire-and-forget (nunca bloqueia o login).
- **Vinculação manual**: Configurações → Meu perfil → "Conectar conta Google"
  (`/api/auth/google/link`, `prompt=select_account`, state com `userId` que
  precisa BATER com a sessão do cookie).
- **Motivos fixos por código** (`?google=<motivo>` em `/entrar` e
  `/painel/configuracoes`): nunca echo de erro; `negado`, `estado`, `codigo`,
  `rede`, `config`, `interno`, `email-nao-verificado`, `email-pendente`,
  `limite`, `vinculado`, `ja-vinculado`.
- Reuso: o state CSRF virou lib genérica (`lib/oauth-state.ts`), compartilhada
  com o OAuth "Entrar com Facebook" do WhatsApp; rate limit e auditoria são os
  mesmos do login por senha (`RateLimitScope = 'login'`, `AuditLog` com
  `{ method: 'google' }`, sem PII).

### Configuração externa (Google Cloud Console)

1. Criar um projeto e habilitar "Google+ API" → tela de consentimento
   (OAuth 2.0, externo, em teste é suficiente para o desenvolvedor).
2. Credenciais → OAuth client ID → tipo **Web application**.
3. **Authorized redirect URI**: `{APP_URL}/api/auth/google/callback`
   (ex.: `https://smartatende.com/api/auth/google/callback`).
4. Copiar Client ID / Client Secret para o `.env`:

```
GOOGLE_CLIENT_ID=...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=...
```

Sem as duas variáveis o botão some do login e o vínculo some do perfil
(degra-dação honesta, sem botão morto). O secret vive só no servidor.

## Perfil completo (Configurações → Meu perfil)

- Campos: nome, e-mail (**somente leitura** — trocar e-mail exige
  re-verificação, fluxo que não existe; limitação documentada), telefone BR,
  CPF/CNPJ, CEP, endereço/número/complemento/bairro/cidade/UF/país.
- **Máscaras no client, dígitos no banco** (`packages/validation/src/brazil.ts`):
  telefone `(11) 99999-9999`, CPF `000.000.000-00`, CNPJ `00.000.000/0000-00`,
  CEP `00000-000`. Tipo CPF/CNPJ sugerido pela quantidade de dígitos (11/14)
  e selecionável; a action remove a máscara de novo — o servidor nunca confia
  no client.
- **Validação matemática REAL de CPF/CNPJ** (dígitos verificadores +
  rejeição de todos-dígitos-iguais: `111.111.111-11` é inválido), validação
  de telefone e UF; schemas Zod em `updateProfileSchema` (shared).
- **CEP automático**: só consulta com 8 dígitos (nunca por tecla), uma vez por
  CEP, via proxy interno `GET /api/cep/[cep]` (o browser nunca chama a ViaCEP
  direto; timeout 4s; 400 inválido / 404 não encontrado / 503 indisponível;
  cache público `s-maxage=86400`). Preenche endereço/bairro/cidade/UF e o
  usuário edita à vontade — **nada é salvo na consulta**, persistir é sempre o
  botão "Salvar alterações".
- **Foto de perfil**: storage local mínimo em `apps/web/public/uploads/avatars`
  (gitignorado; `AVATAR_UPLOAD_DIR` redireciona para testes) — o projeto não
  tem S3/Blob. Validação DEFINITIVA no backend: magic bytes (JPEG/PNG/WebP —
  nunca a extensão do client) + máximo 2 MB; nome `UUID.ext` com flag `wx`;
  substituição na ordem anti-perda (grava novo → atualiza banco → remove
  antigo); remoção limpa o arquivo. `User.avatarUrl` guarda só o caminho.
- **Segurança/IDOR estrutural**: a action usa SEMPRE o usuário da sessão
  (`getCurrentUser`) — não existe campo `userId` no formulário; o `sub` do
  Google nunca sai da lib (`ProfileView` expõe só `googleLinked`); CPF/CNPJ
  nunca vão a logs (auditoria guarda só a ação).

## Edição/apagamento de mensagens (só o painel — WhatsApp honesto)

- **Regra de negócio**: apenas mensagens **OUTBOUND** (da IA), não apagadas,
  podem ser editadas/apagadas; o que o cliente enviou é fato.
- **Honestidade WhatsApp (spec §13)**: a Cloud API **não edita nem apaga**
  mensagem já enviada. Editar/apagar muda SÓ a representação interna:
  `externalId` fica intacto, o corpo novo vale para o painel e para a IA, e o
  apagar é **soft delete** (`deletedAt` + `deletedById`, corpo preservado como
  trilha de auditoria). A interface diz isso em todo ponto de contato (aviso
  no editor, aviso no dialog de confirmação, tooltip do "editada").
- **UI**: balão com ações no hover/foco (lápis + lixeira), edição inline com
  textarea (máx 4096 — limite do texto da Cloud API), dialog de confirmação
  "Apagar mensagem? Essa ação não poderá ser desfeita." [Cancelar] [Apagar].
  Apagada → "Mensagem apagada" sem conteúdo; editada → indicador "editada".
- **Preview desnormalizado** (`Conversation.lastMessagePreview`): recalculado
  quando a mensagem tocada é a MAIS recente (corpo novo na edição; mensagem
  anterior não apagada no delete) — a lista do painel segue correta sem join.
- **IA não quebra**: o histórico é lido ao vivo (`getRecentConversationMessages`)
  — corpo editado entra naturalmente e mensagens com `deletedAt` saem do
  contexto; fila/tools/memória não foram tocados.
- **Isolamento**: `editMessageBody`/`deleteMessageSoft` escopam por
  `conversation: { tenantId }` — tenant A nunca alcança mensagem do tenant B
  (not-found). Auditoria `message.edit`/`message.delete` por sessão.

## Migração

`20260904012209_add_user_profile_google_and_message_edit_delete` — sem perda
de dados, campos novos opcionais (`User.*`), `Message.editedAt/deletedAt/
deletedById`, `enum DocumentType`, índices (`googleId @unique`,
`Message.deletedAt`).

## Variáveis de ambiente novas

| Variável | Uso |
| --- | --- |
| `GOOGLE_CLIENT_ID` | OAuth client do Google (a presença libera o botão) |
| `GOOGLE_CLIENT_SECRET` | Segredo do OAuth — só no servidor, nunca em log |
| `AVATAR_UPLOAD_DIR` | (opcional) diretório dos avatares — testes usam tmp |

## Limitações conhecidas

- E-mail do perfil é somente leitura (troca exigiria re-verificação, fluxo
  inexistente).
- Storage de avatar é em disco local (perde com rebuild de container sem
  volume — mover para S3/Blob numa fase futura).
- O OAuth do Google em produção exige App Review do Google (modo teste já
  funciona para usuários convidados).
- Editar/apagar mensagem é interno: a mensagem enviada no WhatsApp permanece
  original (impossibilidade técnica da Cloud API).
