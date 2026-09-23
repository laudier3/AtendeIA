/**
 * Cria (ou promove) o usuário SUPER_ADMIN — papel GLOBAL, o único que abre
 * /admin (papéis de tenant, mesmo OWNER, nunca dão acesso administrativo).
 *
 * Produção não tem usuário demo; este script é o caminho oficial. O usuário
 * ganha vínculo com um tenant próprio (a sessão EXIGE UserTenant — sem ele o
 * login não segura) e e-mail já verificado (sem o gate da Fase 8).
 *
 * Sem senha no argumento, uma aleatória é gerada e impressa UMA vez.
 * Usuário existente: promove e, se senha informada, redefine a senha.
 * Reexecutar é seguro (idempotente). O admin ganha também uma assinatura
 * ATIVA no tenant dele (sem Stripe — o painel abre direto, sem checkout).
 * Último argumento opcional: código do plano (STARTER | PRO | BUSINESS).
 * Tenant e assinatura são movidos para ele — default: STARTER.
 *
 * Uso (na VPS, dentro do container migrate):
 *   docker compose -f infra/docker/docker-compose.yml \
 *     -f infra/docker/docker-compose.override.yml \
 *     run --rm migrate npx tsx scripts/create-admin.ts \
 *     voce@dominio.com ['SuaSenha123'] ['Seu Nome'] ['Sua Empresa'] [PLANO]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';

// Mesmo .env walk do prisma.config.ts (o tsx não carrega .env sozinho).
let dir = process.cwd();
for (let i = 0; i < 4; i++) {
  const candidate = path.join(dir, '.env');
  if (fs.existsSync(candidate)) {
    loadDotenv({ path: candidate });
    break;
  }
  const parent = path.dirname(dir);
  if (parent === dir) break;
  dir = parent;
}

const { prisma, hashPassword } = await import('../src/index');

const [email, password, name, companyName, planCode] = process.argv.slice(2);

if (!email) {
  console.error('Uso: npx tsx scripts/create-admin.ts <email> [senha] [nome] [empresa] [plano]');
  console.error('Sem senha no argumento, uma aleatória é gerada e impressa.');
  console.error('Plano opcional (STARTER | PRO | BUSINESS) — default STARTER.');
  process.exit(1);
}

const normalizedEmail = email.trim().toLowerCase();
// || em vez de ??: argumento vazio ("") também cai no default — permite
// pular posições, ex.: create-admin.ts email '' '' '' PRO.
const displayName = (name || 'Admin do SaaS').trim();
const tenantName = (companyName || 'Administração').trim();

/** Espelha a política do registerSchema: 8–128, maiúscula, minúscula e número. */
function validatePassword(value: string): void {
  if (
    value.length < 8 ||
    value.length > 128 ||
    !/[a-z]/.test(value) ||
    !/[A-Z]/.test(value) ||
    !/[0-9]/.test(value)
  ) {
    console.error('Senha inválida: 8–128 caracteres, com maiúscula, minúscula e número.');
    process.exit(1);
  }
}

/** Senha aleatória que sempre atende à política (prefixo fixo garante as classes). */
function generatePassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 13; i++) out += chars[crypto.randomInt(chars.length)];
  return `Aa1${out}`;
}

function slugify(value: string): string {
  return (
    value
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'admin'
  );
}

/** Tenant próprio do admin com slug único (sufixo numérico se colidir). */
async function ensureTenant(userId: string, planId: string) {
  const baseSlug = slugify(tenantName);
  let slug = baseSlug;
  let n = 1;
  while (await prisma.tenant.findUnique({ where: { slug } })) {
    n += 1;
    slug = `${baseSlug}-${n}`;
  }
  const tenant = await prisma.tenant.create({
    data: { slug, name: tenantName, planId },
  });
  await prisma.userTenant.create({ data: { userId, tenantId: tenant.id, role: 'OWNER' } });
  console.log(`Tenant criado: "${tenant.name}" (slug ${tenant.slug}, papel OWNER).`);
  return tenant;
}

/**
 * Assinatura ATIVA para o tenant do admin, sem Stripe (o pagamento real
 * continua pelo checkout). Se o tenant já tiver assinatura, só corrige o
 * status — nunca mexe em períodos nem em IDs da Stripe de uma assinatura real.
 */
async function ensureActiveSubscription(tenantId: string, planId: string) {
  const current = await prisma.subscription.findUnique({ where: { tenantId } });
  if (current) {
    if (current.status !== 'ACTIVE' || current.planId !== planId) {
      await prisma.subscription.update({
        where: { tenantId },
        data: { status: 'ACTIVE', cancelAtPeriodEnd: false, planId },
      });
      console.log(
        current.status !== 'ACTIVE'
          ? `Assinatura reativada (status era ${current.status}).`
          : 'Assinatura movida para o novo plano.',
      );
    } else {
      console.log('Assinatura já ativa — nada a fazer.');
    }
    return;
  }
  const now = new Date();
  await prisma.subscription.create({
    data: {
      tenantId,
      planId,
      status: 'ACTIVE',
      currentPeriodStart: now,
      currentPeriodEnd: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
      cancelAtPeriodEnd: false,
    },
  });
  console.log('Assinatura ATIVA criada (30 dias, sem Stripe).');
}

const plan = await prisma.plan.findUnique({
  where: { code: (planCode ?? 'STARTER').trim().toUpperCase() },
});
if (!plan) {
  console.error('Plano não encontrado — rode o seed antes (etapa 7 do deploy.sh).');
  process.exit(1);
}

const existing = await prisma.user.findUnique({
  where: { email: normalizedEmail },
  include: { tenants: { select: { tenantId: true } } },
});

if (existing) {
  const data: {
    globalRole: 'SUPER_ADMIN';
    emailVerifiedAt: Date;
    passwordHash?: string;
  } = {
    globalRole: 'SUPER_ADMIN',
    emailVerifiedAt: new Date(),
  };
  if (password) {
    validatePassword(password);
    data.passwordHash = await hashPassword(password);
  }
  await prisma.user.update({ where: { id: existing.id }, data });
  let tenantId = existing.tenants[0]?.tenantId;
  if (!tenantId) tenantId = (await ensureTenant(existing.id, plan.id)).id;
  const tenantPlan = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { planId: true },
  });
  await ensureActiveSubscription(tenantId, plan.id);
  if (tenantPlan && tenantPlan.planId !== plan.id) {
    await prisma.tenant.update({ where: { id: tenantId }, data: { planId: plan.id } });
    console.log(`Tenant movido para o plano ${plan.code}.`);
  }
  console.log(
    `Usuário ${normalizedEmail} promovido a SUPER_ADMIN${password ? ' (senha redefinida)' : ''} (plano ${plan.code}).`,
  );
} else {
  const chosenPassword = password ?? generatePassword();
  if (password) validatePassword(password);

  const user = await prisma.user.create({
    data: {
      email: normalizedEmail,
      name: displayName,
      passwordHash: await hashPassword(chosenPassword),
      emailVerifiedAt: new Date(),
      globalRole: 'SUPER_ADMIN',
    },
  });
  const tenant = await ensureTenant(user.id, plan.id);
  await ensureActiveSubscription(tenant.id, tenant.planId);
  await prisma.auditLog.create({
    data: {
      action: 'admin.create',
      userId: user.id,
      tenantId: tenant.id,
      metadata: { via: 'scripts/create-admin' },
    },
  });
  console.log(`✅ SUPER_ADMIN criado: ${user.email} (${user.name}) — plano ${plan.code}.`);
  if (!password) console.log(`Senha gerada (anote, não será exibida de novo): ${chosenPassword}`);
}

await prisma.$disconnect();
