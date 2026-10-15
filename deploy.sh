#!/usr/bin/env bash
# ============================================================
# smartatende — deploy de produção na VPS
# Domínio: https://smartatende.com
#
# Uso:      sudo bash deploy.sh [seu-email@dominio.com]
#           (sem o e-mail no argumento, o script pergunta na hora)
# Seguro reexecutar (idempotente): atualiza código, containers
# e TLS sem apagar dados (os volumes do compose ficam intactos).
#
# Requisitos da VPS: Ubuntu/Debian, acesso ao repositório
# (chave SSH no GitHub ou URL https com token) e portas 22/80/443
# liberadas no painel do provedor. Rode como root (o script se
# reexecuta com sudo se necessário).
#
# O que o script faz:
#   1. Instala Docker + Compose v2 + buildx (se faltarem)
#   2. Cria swapfile de 2 GB (se a VPS tiver menos de 2,5 GB de RAM)
#   3. Clona/atualiza o código em /opt/smartatende
#   4. Gera AUTH_SECRET + senha do postgres e grava o .env
#   5. Gera o docker-compose.override.yml de produção
#      (banco/redis só em 127.0.0.1, URLs do domínio, senha do banco)
#   6. Libera 22/80/443 no ufw
#   7. Build + sobe os containers (web, worker, migrate, postgres, redis, nginx)
#   8. Instala nginx do host + emite o certificado (certbot)
# ============================================================
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

# ── Configuração (edite antes de rodar) ─────────────────────
DOMAIN="smartatende.com"
APP_URL="https://${DOMAIN}"
CERTBOT_EMAIL="${1:-}"              # 1º argumento: sudo bash deploy.sh voce@dominio.com
REPO_URL="git@github.com:laudier3/AtendeIA.git"
APP_DIR="/opt/smartatende"
COMPOSE="$APP_DIR/infra/docker/docker-compose.yml"
NGINX_INTERNAL_PORT="8080"          # nginx do container publicado só em 127.0.0.1

log()  { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }
ok()   { printf '   \033[1;32m✔\033[0m %s\n' "$*"; }
warn() { printf '   \033[1;33m⚠\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31mERRO:\033[0m %s\n' "$*" >&2; exit 1; }

# ── 0. Executar como root ───────────────────────────────────
[ "$(id -u)" -eq 0 ] || exec sudo bash "$0" "$@"

# E-mail do Let's Encrypt: vem do 1º argumento; sem argumento, pergunta.
if [ -z "${CERTBOT_EMAIL:-}" ]; then
  printf 'E-mail para o Let'\''s Encrypt (ex.: voce@dominio.com): '
  read -r CERTBOT_EMAIL
fi
[ -n "${CERTBOT_EMAIL:-}" ] || die "informe o e-mail: sudo bash deploy.sh seu-email@dominio.com"

log "1/8 Docker + Compose v2"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || die "plugin 'docker compose' não encontrado — reinstale o Docker."

# BuildKit (buildx) deduplica as camadas idênticas dos builds paralelos de
# web/worker/migrate. Sem ele, o npm ci roda 3× em paralelo e estoura o disco
# de VPS pequenas — nesse caso, serializa os builds (COMPOSE_PARALLEL_LIMIT=1).
if ! docker buildx version >/dev/null 2>&1; then
  apt-get update -qq && apt-get install -y -qq docker-buildx-plugin || true
fi
if docker buildx version >/dev/null 2>&1; then
  ok "buildx (BuildKit) ativo — camadas dos builds paralelos são deduplicadas"
else
  warn "buildx indisponível — builds serializados (COMPOSE_PARALLEL_LIMIT=1)"
  export COMPOSE_PARALLEL_LIMIT=1
fi

log "2/8 Memória/swap (o build do Next precisa de ~2 GB de RAM)"
RAM_MB=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
SWAP_MB=$(awk '/SwapTotal/{print int($2/1024)}' /proc/meminfo)
# Cria swap quando RAM+swap < 6 GB: o build do Next + BuildKit exportando
# 3 imagens + o stack antigo rodando estouram até 3,7 GB de RAM (OOM:
# "failed to execute bake: signal: killed"). A condição antiga (RAM < 2,5
# GB) NÃO dispara em VPS de 4 GB — exatamente onde o OOM aconteceu.
if [ "$((RAM_MB + SWAP_MB))" -lt 6144 ]; then
  fallocate -l 4G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=4096 status=none
  chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  ok "swapfile de 4 GB criado"
fi

log "3/8 Código (git)"
if [ ! -d "$APP_DIR/.git" ]; then
  GIT_SSH_COMMAND="ssh -o StrictHostKeyChecking=accept-new" \
    git clone "$REPO_URL" "$APP_DIR" \
    || die "clone falhou — adicione uma chave SSH da VPS no GitHub ou use URL https com token em REPO_URL."
else
  git -C "$APP_DIR" pull --ff-only origin main \
    || die "git pull falhou — resolva manualmente em $APP_DIR e rode de novo."
fi

log "4/8 Secrets (.env)"
ENV_FILE="$APP_DIR/.env"
[ -f "$ENV_FILE" ] || : > "$ENV_FILE"

set_env() { # set_env CHAVE VALOR — cria ou substitui a linha no .env
  if grep -qE "^$1=" "$ENV_FILE"; then
    sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"
  else
    echo "$1=$2" >> "$ENV_FILE"
  fi
}

if ! grep -qE '^AUTH_SECRET=[^[:space:]]+' "$ENV_FILE"; then
  set_env AUTH_SECRET "$(openssl rand -base64 32)"
  ok "AUTH_SECRET gerada"
fi
if ! grep -qE '^POSTGRES_PASSWORD=[^[:space:]]+' "$ENV_FILE"; then
  set_env POSTGRES_PASSWORD "$(openssl rand -hex 16)"
  ok "senha do postgres gerada"
fi
DB_PASSWORD=$(grep -E '^POSTGRES_PASSWORD=[^[:space:]]+' "$ENV_FILE" | tail -1 | cut -d= -f2-)

set_env NODE_ENV production
set_env APP_URL "$APP_URL"
set_env NEXT_PUBLIC_APP_URL "$APP_URL"
set_env DATABASE_URL "postgresql://smartatende:${DB_PASSWORD}@localhost:5436/smartatende?schema=public"
set_env REDIS_URL "redis://localhost:6383"
chmod 600 "$ENV_FILE"
ok ".env pronto — integrações opcionais (Stripe, Resend, WhatsApp…): copie do .env.example"

log "5/8 Override de produção do compose (portas locais + URLs do domínio)"
OVERRIDE="$APP_DIR/infra/docker/docker-compose.override.yml"
# Chave publicável da Stripe (checkout embutido): NEXT_PUBLIC_* é inlinado
# no BUILD do web — sem isso o botão de assinar aparece desabilitado.
STRIPE_PK=$(grep -E '^NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=[^[:space:]]+' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)
# Chave da Evolution API (canal WhatsApp alternativo): o serviço evolution
# exige o nome AUTHENTICATION_API_KEY — o .env guarda como EVOLUTION_API_KEY
# e o override converte. Vazia = serviço fica com o default do compose (dev).
EVOLUTION_KEY=$(grep -E '^EVOLUTION_API_KEY=[^[:space:]]+' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)
cat > "$OVERRIDE" <<EOF
# GERADO pelo deploy.sh — NÃO editar nem commitar (contém secrets).
services:
  postgres:
    environment:
      POSTGRES_PASSWORD: ${DB_PASSWORD}
    ports: !override ['127.0.0.1:5436:5432']
  redis:
    ports: !override ['127.0.0.1:6383:6379']
  migrate:
    environment:
      DATABASE_URL: postgresql://smartatende:${DB_PASSWORD}@postgres:5432/smartatende?schema=public
  web:
    build:
      args:
        NEXT_PUBLIC_APP_URL: ${APP_URL}
        NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: ${STRIPE_PK}
    environment:
      DATABASE_URL: postgresql://smartatende:${DB_PASSWORD}@postgres:5432/smartatende?schema=public
      APP_URL: ${APP_URL}
      NEXT_PUBLIC_APP_URL: ${APP_URL}
  worker:
    environment:
      DATABASE_URL: postgresql://smartatende:${DB_PASSWORD}@postgres:5432/smartatende?schema=public
      APP_URL: ${APP_URL}
  nginx:
    ports: !override ['127.0.0.1:${NGINX_INTERNAL_PORT}:80']
EOF
# Evolution API (canal WhatsApp alternativo): a chave do .env e a senha do
# banco entram SÓ aqui (o compose principal usa defaults de dev — o compose
# não interpola ${POSTGRES_PASSWORD} do .env da raiz, só env_file).
if [ -n "${EVOLUTION_KEY:-}" ]; then
  cat >> "$OVERRIDE" <<INNER
  evolution:
    environment:
      AUTHENTICATION_API_KEY: ${EVOLUTION_KEY}
      DATABASE_CONNECTION_URI: postgresql://smartatende:${DB_PASSWORD}@postgres:5432/evolution_api?schema=evolution_api
INNER
fi
chmod 600 "$OVERRIDE"
ok "override gravado (⚠ trocar POSTGRES_PASSWORD depois do 1º up exige recriar o volume: docker compose down -v)"

log "6/8 Firewall"
if command -v ufw >/dev/null 2>&1; then
  ufw allow 22/tcp >/dev/null 2>&1 || true # se o SSH usa outra porta, ajuste aqui!
  ufw allow 80/tcp >/dev/null 2>&1 || true
  ufw allow 443/tcp >/dev/null 2>&1 || true
  ufw status | grep -q 'Status: active' || ufw --force enable
  ok "ufw: 22, 80 e 443 liberadas"
fi

log "7/8 Build + subida dos containers (a primeira vez demora alguns minutos)"
# -f do override explícito: com -f, o compose NÃO carrega sozinho o
# docker-compose.override.yml ao lado (testado no compose 2.40+) — sem
# isso as portas/senha/URLs do override são ignoradas silenciosamente.
# COMPOSE_PARALLEL_LIMIT=1: um build por vez — web e worker rodam o mesmo
# build do Next em paralelo e o pico de RAM do BuildKit mata o processo
# (OOM: "failed to execute bake: signal: killed" durante o export).
COMPOSE_PARALLEL_LIMIT=1 docker compose -f "$COMPOSE" -f "$OVERRIDE" up -d --build --remove-orphans || die "up falhou — veja: docker compose -f $COMPOSE -f $OVERRIDE logs migrate. Se o postgres foi criado antes do override (senha antiga no volume): docker compose -f $COMPOSE -f $OVERRIDE down -v e rode o deploy de novo."
# O nginx interno cacheia o IP do web; reload evita 502 após recriar o web.
docker exec smartatende-nginx-1 nginx -s reload 2>/dev/null || true
docker compose -f "$COMPOSE" -f "$OVERRIDE" ps

log "8/8 HTTPS — nginx do host + Let's Encrypt"
if [ -d "/etc/letsencrypt/live/${DOMAIN}" ]; then
  ok "certificado existente — HTTPS já configurado"
else
  if ! command -v nginx >/dev/null 2>&1; then
    apt-get update -qq && apt-get install -y -qq nginx certbot python3-certbot-nginx
  fi

  cat > /etc/nginx/sites-available/smartatende <<'EOF'
# smartatende — proxy do host (TLS gerenciado pelo certbot) → container em 127.0.0.1:8080
server {
    listen 80;
    listen [::]:80;
    server_name smartatende.com;

    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 60s;
    }
}
EOF
  ln -sf /etc/nginx/sites-available/smartatende /etc/nginx/sites-enabled/smartatende
  rm -f /etc/nginx/sites-enabled/default
  nginx -t || die "config do nginx do host inválida"
  systemctl enable --now nginx >/dev/null 2>&1 || service nginx start

  RESOLVE_OK=0
  if command -v dig >/dev/null 2>&1 && dig +short "$DOMAIN" A | grep -q .; then RESOLVE_OK=1; fi
  if getent hosts "$DOMAIN" >/dev/null 2>&1; then RESOLVE_OK=1; fi
  if [ "$RESOLVE_OK" -ne 1 ]; then
    warn "DNS de ${DOMAIN} ainda não aponta para esta VPS."
    warn "Crie o registro A apontando para $(curl -fsS -m 5 ifconfig.me 2>/dev/null || echo 'o IP da VPS') e rode o script de novo."
    exit 0
  fi

  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --redirect -m "$CERTBOT_EMAIL"
  ok "certificado emitido (renovação automática via timer do certbot)"
fi

log "Aguardando o web responder em /api/ready (até 90s)"
for i in $(seq 1 30); do
  if curl -fsS -m 5 "http://127.0.0.1:${NGINX_INTERNAL_PORT}/api/ready" >/dev/null 2>&1; then
    ok "web pronto (tentativa $i)"
    break
  fi
  if [ "$i" -eq 30 ]; then
    warn "web ainda não respondeu — veja: docker compose -f $COMPOSE -f $OVERRIDE ps && docker compose -f $COMPOSE -f $OVERRIDE logs web worker migrate"
  fi
  sleep 3
done

cat <<FIM

✅ Deploy concluído — https://${DOMAIN}

Próximos passos:
  1. Crie o primeiro usuário real em https://${DOMAIN}/registrar
     (em produção o seed cria SÓ os planos — sem usuário/senha demo).
     Admin do SaaS (papel global, abre /admin):
       docker compose -f $COMPOSE -f $OVERRIDE run --rm migrate \
         npx tsx scripts/create-admin.ts voce@dominio.com 'SuaSenha123'
  2. Preencha integrações opcionais em ${ENV_FILE} e rode o script de novo.
  3. OAuth (WhatsApp/Google): registre a redirect URI exata do domínio (ver .env.example).
  4. Backups: agende um pg_dump diário do container smartatende-postgres-1.
  5. Para atualizar o app: rode sudo bash deploy.sh de novo.
FIM
