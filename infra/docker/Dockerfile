# syntax=docker/dockerfile:1
# smartatende — imagem única para web e worker (compose muda só o CMD).
# Build context = raiz do monorepo (ver build.context no compose).

# ---------- deps: dependências de todos os workspaces ----------
FROM node:24-alpine AS deps
WORKDIR /repo
COPY package.json package-lock.json .npmrc ./
COPY apps ./apps
COPY packages ./packages
RUN npm ci

# ---------- migrator: one-shot de migrations + seed ----------
FROM deps AS migrator
WORKDIR /repo/packages/database
CMD ["sh", "-c", "npx prisma migrate deploy && npx prisma db seed"]

# ---------- build: build do Next (standalone) + bundle do worker ----------
FROM deps AS build
WORKDIR /repo
ARG NEXT_PUBLIC_APP_URL=http://localhost
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL
# NEXT_PUBLIC_* é inlinado no BUILD — o checkout embutido da Stripe
# precisa da chave publicável aqui (o env_file só vale no runtime).
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=
ENV NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=$NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
RUN npm run build --workspace @smartatende/web
RUN npm run worker:build --workspace @smartatende/web

# ---------- runner: imagem final, sem root ----------
FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN addgroup -S nodejs && adduser -S nextjs -G nodejs

# standalone do Next + assets + bundle do worker
COPY --from=build --chown=nextjs:nodejs /repo/apps/web/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=nextjs:nodejs /repo/apps/web/public ./apps/web/public
COPY --from=build --chown=nextjs:nodejs /repo/apps/web/.worker ./apps/web/.worker

USER nextjs
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
