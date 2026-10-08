import 'server-only';

import { prisma } from '@smartatende/database';
import type { AffiliateStatus, CommissionStatus, PayoutStatus } from './admin-types';
import { createAffiliate } from '@/lib/affiliate/affiliate-core';
import { AFFILIATE_DEFAULTS } from '@/lib/affiliate/settings';
import { formatPrice } from '@/lib/format';
import { ACTIVE_SUBSCRIPTION_STATUSES } from '@/lib/subscription-core';
import { pauseTenantConnections } from '@/lib/whatsapp/connection-pause';

/**
 * Camada de dados e operações da área /admin — SERVER-ONLY. Toda ação
 * sensível grava AuditLog (ator + recurso + timestamp; nunca senha,
 * token ou segredo — spec §31) e TODA listagem é paginada no backend
 * (spec §36). Agregações paralelizadas (Promise.all) para o dashboard
 * não disparar dezenas de queries sequenciais (spec §37).
 */

// ─── Dashboard ───────────────────────────────────────────────────────────

export type AdminDashboardStats = {
  users: { total: number; newLast30d: number; blocked: number };
  tenants: { total: number };
  subscriptions: {
    total: number;
    active: number;
    trialing: number;
    canceled: number;
    pastDue: number;
    mrrCents: number;
  };
  affiliates: { total: number; active: number };
  payments: { total: number; amountCents: number };
};

export async function getAdminDashboardStats(): Promise<AdminDashboardStats> {
  const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [
    usersTotal,
    usersNew,
    usersBlocked,
    tenantsTotal,
    subTotal,
    subActive,
    subPastDue,
    subCanceled,
    subTrialing,
    mrr,
    affiliatesTotal,
    affiliatesActive,
    paymentsTotal,
    paymentsSum,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { createdAt: { gte: since30d } } }),
    prisma.user.count({ where: { blockedAt: { not: null } } }),
    prisma.tenant.count(),
    prisma.subscription.count(),
    prisma.subscription.count({ where: { status: 'ACTIVE' } }),
    prisma.subscription.count({ where: { status: 'PAST_DUE' } }),
    prisma.subscription.count({ where: { status: 'CANCELED' } }),
    prisma.subscription.count({ where: { status: 'TRIALING' } }),
    // MRR: soma dos preços dos planos das assinaturas ativas.
    prisma.subscription.findMany({
      where: { status: 'ACTIVE' },
      select: { plan: { select: { priceCents: true } } },
    }),
    prisma.affiliate.count(),
    prisma.affiliate.count({ where: { status: 'ACTIVE' } }),
    prisma.payment.count({ where: { status: 'PAID' } }),
    prisma.payment.aggregate({ where: { status: 'PAID' }, _sum: { amountCents: true } }),
  ]);

  return {
    users: { total: usersTotal, newLast30d: usersNew, blocked: usersBlocked },
    tenants: { total: tenantsTotal },
    subscriptions: {
      total: subTotal,
      active: subActive,
      trialing: subTrialing,
      canceled: subCanceled,
      pastDue: subPastDue,
      mrrCents: mrr.reduce((acc, row) => acc + row.plan.priceCents, 0),
    },
    affiliates: { total: affiliatesTotal, active: affiliatesActive },
    payments: { total: paymentsTotal, amountCents: paymentsSum._sum.amountCents ?? 0 },
  };
}

// ─── Usuários ────────────────────────────────────────────────────────────

export type AdminUserRow = {
  id: string;
  name: string;
  email: string;
  globalRole: string | null;
  blockedAt: Date | null;
  createdAt: Date;
  tenantCount: number;
  firstTenant: { name: string; role: string } | null;
  isAffiliate: boolean;
};

export async function listAdminUsers(input: {
  page: number;
  pageSize: number;
  q?: string | undefined;
  blocked?: 'only' | 'exclude' | undefined;
}): Promise<{ total: number; rows: AdminUserRow[] }> {
  const where = {
    ...(input.q
      ? {
          OR: [
            { name: { contains: input.q, mode: 'insensitive' as const } },
            { email: { contains: input.q, mode: 'insensitive' as const } },
          ],
        }
      : {}),
    ...(input.blocked === 'only'
      ? { blockedAt: { not: null } }
      : input.blocked === 'exclude'
        ? { blockedAt: null }
        : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        name: true,
        email: true,
        globalRole: true,
        blockedAt: true,
        createdAt: true,
        affiliate: { select: { id: true } },
        tenants: {
          take: 1,
          orderBy: { joinedAt: 'asc' },
          select: { role: true, tenant: { select: { name: true } } },
        },
        _count: { select: { tenants: true } },
      },
    }),
  ]);

  return {
    total,
    rows: rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      globalRole: row.globalRole,
      blockedAt: row.blockedAt,
      createdAt: row.createdAt,
      tenantCount: row._count.tenants,
      firstTenant: row.tenants[0]
        ? { name: row.tenants[0].tenant.name, role: row.tenants[0].role }
        : null,
      isAffiliate: row.affiliate !== null,
    })),
  };
}

export async function getAdminUserDetail(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      avatarUrl: true,
      phone: true,
      emailVerifiedAt: true,
      googleId: true,
      globalRole: true,
      blockedAt: true,
      createdAt: true,
      affiliate: {
        select: {
          id: true,
          code: true,
          status: true,
          pixKeyType: true,
          pixKeyMasked: true,
        },
      },
      tenants: {
        orderBy: { joinedAt: 'asc' },
        select: {
          role: true,
          joinedAt: true,
          tenant: {
            select: {
              id: true,
              name: true,
              slug: true,
              plan: { select: { code: true, name: true } },
              subscription: { select: { status: true } },
            },
          },
        },
      },
      // Sem senha/token: nunca expor segredos (spec §6).
    },
  });
  if (!user) return null;
  return {
    ...user,
    // sub do Google não é segredo, mas é identificador externo — máscara.
    googleLinked: Boolean(user.googleId),
  };
}

/** Edição administrativa do usuário: APENAS campos permitidos (spec §6).
 * Nunca senha/email — bloqueio/desbloqueio e nome. Auditado. */
export async function adminUpdateUser(input: {
  userId: string;
  name?: string | undefined;
  blocked?: boolean | undefined;
  adminUserId: string;
}): Promise<'ok' | 'not_found' | 'self' | 'last_admin'> {
  const target = await prisma.user.findUnique({ where: { id: input.userId } });
  if (!target) return 'not_found';

  // Anti-lockout: SUPER_ADMIN não pode bloquear a si mesmo.
  if (
    input.blocked === true &&
    target.globalRole === 'SUPER_ADMIN' &&
    target.id === input.adminUserId
  ) {
    return 'self';
  }
  // Anti-lockout: não bloquear o ÚLTIMO SUPER_ADMIN ativo.
  if (input.blocked === true && target.globalRole === 'SUPER_ADMIN') {
    const otherAdmins = await prisma.user.count({
      where: { globalRole: 'SUPER_ADMIN', blockedAt: null, id: { not: target.id } },
    });
    if (otherAdmins === 0) return 'last_admin';
  }

  await prisma.user.update({
    where: { id: target.id },
    data: {
      ...(typeof input.name === 'string' ? { name: input.name.trim().slice(0, 120) } : {}),
      ...(typeof input.blocked === 'boolean'
        ? { blockedAt: input.blocked ? new Date() : null }
        : {}),
    },
  });
  await prisma.auditLog.create({
    data: {
      action:
        input.blocked === true
          ? 'admin.user_blocked'
          : input.blocked === false
            ? 'admin.user_unblocked'
            : 'admin.user_updated',
      userId: input.adminUserId,
      metadata: {
        targetUserId: target.id,
        fields: { name: input.name !== undefined, blocked: input.blocked !== undefined },
      },
    },
  });
  return 'ok';
}

// ─── Tenants ─────────────────────────────────────────────────────────────

export async function listAdminTenants(input: {
  page: number;
  pageSize: number;
  q?: string | undefined;
}): Promise<{ total: number; rows: unknown[] }> {
  const where = input.q
    ? {
        OR: [
          { name: { contains: input.q, mode: 'insensitive' as const } },
          { slug: { contains: input.q, mode: 'insensitive' as const } },
        ],
      }
    : {};
  const [total, rows] = await Promise.all([
    prisma.tenant.count({ where }),
    prisma.tenant.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        name: true,
        slug: true,
        createdAt: true,
        plan: { select: { code: true, name: true, priceCents: true } },
        subscription: { select: { status: true, cancelAtPeriodEnd: true } },
        _count: { select: { users: true, conversations: { where: { deletedAt: null } } } },
      },
    }),
  ]);
  return { total, rows };
}

export async function getAdminTenantDetail(tenantId: string) {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: {
      id: true,
      name: true,
      slug: true,
      whatsappNumber: true,
      createdAt: true,
      plan: { select: { code: true, name: true, priceCents: true, limits: true } },
      subscription: {
        select: {
          status: true,
          stripeCustomerId: true,
          stripeSubscriptionId: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          cancelAtPeriodEnd: true,
          canceledAt: true,
        },
      },
      users: {
        orderBy: { joinedAt: 'asc' },
        select: {
          role: true,
          joinedAt: true,
          user: { select: { id: true, name: true, email: true, blockedAt: true } },
        },
      },
      whatsappConnections: {
        orderBy: { createdAt: 'desc' },
        // Display apenas: NUNCA accessTokenEncrypted/verifyToken (spec §31).
        select: {
          id: true,
          phoneNumberId: true,
          displayName: true,
          phone: true,
          status: true,
          tokenExpiresAt: true,
          webhookVerifiedAt: true,
        },
      },
      _count: {
        select: {
          contacts: true,
          conversations: { where: { deletedAt: null } },
          payments: true,
        },
      },
    },
  });
  return tenant;
}

// ─── Assinaturas ─────────────────────────────────────────────────────────

export async function listAdminSubscriptions(input: {
  page: number;
  pageSize: number;
  status?: 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | undefined;
  q?: string | undefined;
}): Promise<{ total: number; rows: unknown[] }> {
  const where = {
    ...(input.status ? { status: input.status } : {}),
    ...(input.q ? { tenant: { name: { contains: input.q, mode: 'insensitive' as const } } } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.subscription.count({ where }),
    prisma.subscription.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        status: true,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: true,
        canceledAt: true,
        createdAt: true,
        tenant: { select: { id: true, name: true, slug: true } },
        plan: { select: { code: true, name: true, priceCents: true } },
      },
    }),
  ]);
  return { total, rows };
}

/**
 * Cancela UMA assinatura na hora (admin → Assinaturas): cancel imediato
 * na Stripe (best-effort) + CANCELED local + integração WhatsApp pausada.
 * O cancelamento de fim de período em Configurações é outro fluxo — aqui
 * o corte é IMEDIATO, sem esperar a renovação.
 */
export async function adminCancelSubscription(input: {
  subscriptionId: string;
  adminUserId: string;
}): Promise<
  | { status: 'ok'; pausedConnections: number; stripeCancelled: boolean }
  | { status: 'not_found' }
  | { status: 'not_cancellable' }
> {
  const sub = await prisma.subscription.findUnique({
    where: { id: input.subscriptionId },
    select: { id: true, tenantId: true, status: true, stripeSubscriptionId: true },
  });
  if (!sub) return { status: 'not_found' };
  if (sub.status === 'CANCELED') return { status: 'not_cancellable' };

  // Stripe best-effort ANTES do banco (mesmo padrão do desativar plano):
  // se a chamada falhar, o corte local abaixo já tira o acesso.
  let stripeCancelled = false;
  if (sub.stripeSubscriptionId) {
    try {
      const { getStripe } = await import('@/lib/billing/stripe');
      const stripe = getStripe();
      if (stripe) {
        await stripe.subscriptions.cancel(sub.stripeSubscriptionId);
        stripeCancelled = true;
      }
    } catch (error) {
      console.error(
        `[admin] falha ao cancelar subscription ${sub.stripeSubscriptionId} na Stripe:`,
        error,
      );
    }
  }

  await prisma.$transaction([
    prisma.subscription.update({
      where: { id: sub.id },
      data: {
        status: 'CANCELED',
        canceledAt: new Date(),
        cancelAtPeriodEnd: false,
        trialEndsAt: null,
      },
    }),
    prisma.auditLog.create({
      data: {
        action: 'admin.subscription_cancelled',
        userId: input.adminUserId,
        tenantId: sub.tenantId,
        metadata: { subscriptionId: sub.id },
      },
    }),
  ]);

  // Pausa DEPOIS do corte persistido: se pausar falhar, o gate de
  // assinatura já bloqueia o acesso mesmo assim (fail-open no log).
  let pausedConnections = 0;
  try {
    pausedConnections = await pauseTenantConnections(sub.tenantId);
  } catch (error) {
    console.error(`[admin] falha ao pausar conexões do tenant ${sub.tenantId}:`, error);
  }
  return { status: 'ok', pausedConnections, stripeCancelled };
}

// ─── Planos ──────────────────────────────────────────────────────────────

export async function listAdminPlans() {
  const plans = await prisma.plan.findMany({
    orderBy: { priceCents: 'asc' },
    select: {
      id: true,
      code: true,
      name: true,
      priceCents: true,
      active: true,
      limits: true,
      createdAt: true,
      _count: {
        select: {
          tenants: true,
          // Contagem FILTRADA: só as assinaturas que ainda dão acesso —
          // o botão Desativar confirma o corte quando houver alguma.
          subscriptions: { where: { status: { in: [...ACTIVE_SUBSCRIPTION_STATUSES] } } },
        },
      },
    },
  });
  return plans;
}

/** Cria plano (nunca mexe em assinaturas existentes — spec §9). */
export async function adminCreatePlan(input: {
  code: string;
  name: string;
  priceCents: number;
  limits: Record<string, number>;
  adminUserId: string;
}): Promise<'ok' | 'duplicate'> {
  const existing = await prisma.plan.findUnique({ where: { code: input.code } });
  if (existing) return 'duplicate';
  const plan = await prisma.plan.create({
    data: {
      code: input.code,
      name: input.name,
      priceCents: input.priceCents,
      limits: input.limits,
    },
  });
  await prisma.auditLog.create({
    data: {
      action: 'admin.plan_created',
      userId: input.adminUserId,
      metadata: { planId: plan.id, code: plan.code, priceCents: plan.priceCents },
    },
  });
  return 'ok';
}

/**
 * Edita plano: preço/limites/ativo. DESATIVAR um plano ativo também
 * cancela as assinaturas que ainda dão acesso nele — o dono espera que
 * "desativar" corte o acesso na hora. Cancelamento local imediato (o
 * gate responde ao banco) + cancelamento na Stripe best-effort (se
 * falhar, o webhook `deleted` reconcilia quando chegar). Reativar NÃO
 * devolve o acesso: assinaturas seguem CANCELED — o cliente reassina se
 * quiser. Edições de preço/limites continuam sem tocar em assinaturas.
 */
export async function adminUpdatePlan(input: {
  planId: string;
  name?: string | undefined;
  priceCents?: number | undefined;
  active?: boolean | undefined;
  limits?: Record<string, number> | undefined;
  adminUserId: string;
}): Promise<{ status: 'ok'; cancelledSubscriptions: number } | { status: 'not_found' }> {
  const existing = await prisma.plan.findUnique({ where: { id: input.planId } });
  if (!existing) return { status: 'not_found' };

  // Preços da Stripe são IMUTÁVEIS: mudou o valor → esquece o
  // stripePriceId (o próximo checkout cria um Price novo via
  // ensurePriceForPlan) e arquiva o antigo best-effort. Assinaturas
  // existentes seguem no preço antigo até a próxima renovação/cobrança.
  const priceChanged = input.priceCents !== undefined && input.priceCents !== existing.priceCents;
  if (priceChanged && existing.stripePriceId) {
    try {
      const { getStripe } = await import('@/lib/billing/stripe');
      const stripe = getStripe();
      if (stripe) await stripe.prices.update(existing.stripePriceId, { active: false });
    } catch (error) {
      console.error('[admin] falha ao arquivar price antigo na Stripe:', error);
    }
  }

  await prisma.plan.update({
    where: { id: existing.id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.priceCents !== undefined ? { priceCents: input.priceCents } : {}),
      ...(priceChanged ? { stripePriceId: null } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
      ...(input.limits !== undefined ? { limits: input.limits } : {}),
    },
  });
  await prisma.auditLog.create({
    data: {
      action: 'admin.plan_updated',
      userId: input.adminUserId,
      metadata: {
        planId: existing.id,
        fields: {
          name: input.name !== undefined,
          priceCents: input.priceCents !== undefined,
          active: input.active !== undefined,
          limits: input.limits !== undefined,
        },
      },
    },
  });

  // Desativação (ativo → inativo): corta o acesso das assinaturas do plano.
  let cancelledSubscriptions = 0;
  if (input.active === false && existing.active) {
    const activeSubs = await prisma.subscription.findMany({
      where: { planId: existing.id, status: { in: [...ACTIVE_SUBSCRIPTION_STATUSES] } },
      select: { tenantId: true, stripeSubscriptionId: true },
    });
    cancelledSubscriptions = activeSubs.length;

    // Stripe best-effort ANTES do banco: cancelar lá dispara o webhook
    // `deleted`; se a chamada falhar, o estado local CANCELED abaixo já
    // corta o acesso e o webhook reconcilia quando voltar a chegar.
    for (const sub of activeSubs) {
      if (!sub.stripeSubscriptionId) continue;
      try {
        const { getStripe } = await import('@/lib/billing/stripe');
        const stripe = getStripe();
        if (stripe) await stripe.subscriptions.cancel(sub.stripeSubscriptionId);
      } catch (error) {
        console.error(
          `[admin] falha ao cancelar subscription ${sub.stripeSubscriptionId} na Stripe:`,
          error,
        );
      }
    }
    if (cancelledSubscriptions > 0) {
      await prisma.subscription.updateMany({
        where: { planId: existing.id, status: { in: [...ACTIVE_SUBSCRIPTION_STATUSES] } },
        data: {
          status: 'CANCELED',
          canceledAt: new Date(),
          cancelAtPeriodEnd: false,
          trialEndsAt: null,
        },
      });
      // Integração WhatsApp acompanha o corte na hora (fica pausada).
      for (const sub of activeSubs) {
        await pauseTenantConnections(sub.tenantId);
      }
    }
    await prisma.auditLog.create({
      data: {
        action: 'admin.plan_deactivated',
        userId: input.adminUserId,
        metadata: { planId: existing.id, cancelledSubscriptions },
      },
    });
  }
  return { status: 'ok', cancelledSubscriptions };
}

// ─── Afiliados (admin) ───────────────────────────────────────────────────

export async function listAdminAffiliates(input: {
  page: number;
  pageSize: number;
  q?: string | undefined;
  status?: 'ACTIVE' | 'DISABLED' | undefined;
}): Promise<{ total: number; rows: unknown[] }> {
  const where = {
    ...(input.status ? { status: input.status as AffiliateStatus } : {}),
    ...(input.q
      ? {
          OR: [
            { code: { contains: input.q, mode: 'insensitive' as const } },
            { user: { name: { contains: input.q, mode: 'insensitive' as const } } },
            { user: { email: { contains: input.q, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.affiliate.count({ where }),
    prisma.affiliate.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        code: true,
        status: true,
        pixKeyType: true,
        pixKeyMasked: true,
        createdAt: true,
        user: { select: { id: true, name: true, email: true, blockedAt: true } },
        _count: { select: { clicks: true, referrals: true, commissions: true } },
      },
    }),
  ]);
  return { total, rows };
}

export async function getAdminAffiliateDetail(affiliateId: string) {
  const affiliate = await prisma.affiliate.findUnique({
    where: { id: affiliateId },
    select: {
      id: true,
      code: true,
      status: true,
      pixKeyType: true,
      pixKeyMasked: true,
      pixKeyChangedAt: true,
      createdAt: true,
      user: { select: { id: true, name: true, email: true } },
      pixKeyHistory: {
        orderBy: { changedAt: 'desc' },
        take: 10,
        select: { pixKeyType: true, pixKeyMasked: true, changedAt: true },
      },
      _count: { select: { clicks: true, referrals: true } },
    },
  });
  return affiliate;
}

/** ADMIN_CREATED_AFFILIATE (spec §31) — transforma usuário em afiliado. */
export async function adminCreateAffiliate(input: {
  userId: string;
  adminUserId: string;
}): Promise<'ok' | 'user_not_found' | 'blocked'> {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true, blockedAt: true },
  });
  if (!user) return 'user_not_found';
  if (user.blockedAt) return 'blocked';
  const affiliate = await createAffiliate(user.id);
  await prisma.auditLog.create({
    data: {
      action: 'admin.affiliate_created',
      userId: input.adminUserId,
      metadata: { affiliateId: affiliate.id, targetUserId: user.id },
    },
  });
  return 'ok';
}

export async function adminSetAffiliateStatus(input: {
  affiliateId: string;
  status: 'ACTIVE' | 'DISABLED';
  adminUserId: string;
}): Promise<'ok' | 'not_found'> {
  const affiliate = await prisma.affiliate.findUnique({ where: { id: input.affiliateId } });
  if (!affiliate) return 'not_found';
  await prisma.affiliate.update({ where: { id: affiliate.id }, data: { status: input.status } });
  await prisma.auditLog.create({
    data: {
      action: input.status === 'ACTIVE' ? 'admin.affiliate_activated' : 'admin.affiliate_disabled',
      userId: input.adminUserId,
      metadata: { affiliateId: affiliate.id },
    },
  });
  return 'ok';
}

// ─── Indicações (admin) ──────────────────────────────────────────────────

const PERIOD_FILTERS = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
} as const;

export async function listAdminReferrals(input: {
  page: number;
  pageSize: number;
  affiliateId?: string | undefined;
  status?: 'ATTRIBUTED' | 'SIGNED_UP' | 'CONVERTED' | 'EXPIRED' | undefined;
  period?: '7d' | '30d' | '90d' | undefined;
  q?: string | undefined;
}): Promise<{ total: number; rows: unknown[] }> {
  const periodDays = input.period ? PERIOD_FILTERS[input.period] : undefined;
  const where = {
    ...(input.affiliateId ? { affiliateId: input.affiliateId } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(periodDays
      ? { createdAt: { gte: new Date(Date.now() - periodDays * 24 * 60 * 60 * 1000) } }
      : {}),
    ...(input.q
      ? {
          OR: [
            { affiliate: { user: { name: { contains: input.q, mode: 'insensitive' as const } } } },
            { referredUser: { name: { contains: input.q, mode: 'insensitive' as const } } },
            { referredUser: { email: { contains: input.q, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.referral.count({ where }),
    prisma.referral.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        status: true,
        attributedAt: true,
        signedUpAt: true,
        convertedAt: true,
        createdAt: true,
        affiliate: {
          select: { id: true, code: true, user: { select: { name: true, email: true } } },
        },
        referredUser: { select: { id: true, name: true, email: true } },
        tenant: { select: { id: true, name: true, plan: { select: { code: true } } } },
        commissions: { select: { id: true, status: true, amountCents: true } },
      },
    }),
  ]);
  return { total, rows };
}

// ─── Comissões (admin) ───────────────────────────────────────────────────

export async function listAdminCommissions(input: {
  page: number;
  pageSize: number;
  status?: string | undefined;
  affiliateId?: string | undefined;
}): Promise<{ total: number; rows: unknown[] }> {
  const where = {
    ...(input.status ? { status: input.status as CommissionStatus } : {}),
    ...(input.affiliateId ? { affiliateId: input.affiliateId } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.affiliateCommission.count({ where }),
    prisma.affiliateCommission.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        amountCents: true,
        status: true,
        approvedAt: true,
        paidAt: true,
        reversedAt: true,
        canceledAt: true,
        createdAt: true,
        payoutId: true,
        affiliate: {
          select: { id: true, code: true, user: { select: { name: true, email: true } } },
        },
        referral: {
          select: {
            id: true,
            referredUser: { select: { name: true, email: true } },
            tenant: { select: { id: true, name: true } },
          },
        },
      },
    }),
  ]);
  return { total, rows };
}

type CommissionTransition = 'approved' | 'canceled' | 'reversed';

/** Transições administrativas de comissão — SEMPRE auditadas (spec §31).
 * Nunca apagar: reversão muda status e libera a reserva de saque. */
export async function adminTransitionCommission(input: {
  commissionId: string;
  transition: CommissionTransition;
  adminUserId: string;
}): Promise<'ok' | 'not_found' | 'invalid_state'> {
  const commission = await prisma.affiliateCommission.findUnique({
    where: { id: input.commissionId },
    select: { id: true, status: true, payoutId: true, affiliateId: true },
  });
  if (!commission) return 'not_found';

  const valid: Record<CommissionTransition, string[]> = {
    approved: ['PENDING', 'REVERSED'],
    canceled: ['PENDING', 'AVAILABLE'],
    reversed: ['PENDING', 'AVAILABLE'],
  };
  if (!valid[input.transition].includes(commission.status)) return 'invalid_state';

  const data: Record<CommissionTransition, object> = {
    approved: { status: 'AVAILABLE', approvedAt: new Date(), canceledAt: null, reversedAt: null },
    canceled: { status: 'CANCELED', canceledAt: new Date(), payoutId: null },
    reversed: { status: 'REVERSED', reversedAt: new Date(), payoutId: null },
  };
  await prisma.affiliateCommission.update({
    where: { id: commission.id },
    data: data[input.transition] as never,
  });
  await prisma.auditLog.create({
    data: {
      action: `admin.commission_${input.transition}`,
      userId: input.adminUserId,
      metadata: {
        commissionId: commission.id,
        affiliateId: commission.affiliateId,
        previousStatus: commission.status,
      },
    },
  });
  return 'ok';
}

// ─── Saques (admin) ──────────────────────────────────────────────────────

export async function listAdminPayouts(input: {
  page: number;
  pageSize: number;
  status?: 'REQUESTED' | 'PAID' | 'CANCELED' | undefined;
}): Promise<{ total: number; rows: unknown[] }> {
  const where = { ...(input.status ? { status: input.status as PayoutStatus } : {}) };
  const [total, rows] = await Promise.all([
    prisma.affiliatePayout.count({ where }),
    prisma.affiliatePayout.findMany({
      where,
      orderBy: { requestedAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        amountCents: true,
        status: true,
        pixKeyType: true,
        pixKeyMasked: true,
        requestedAt: true,
        processedAt: true,
        externalReference: true,
        notes: true,
        processedBy: { select: { id: true, name: true } },
        affiliate: {
          select: { id: true, code: true, user: { select: { id: true, name: true, email: true } } },
        },
        _count: { select: { commissions: true } },
      },
    }),
  ]);
  return { total, rows };
}

/** Cancelamento administrativo de saque REQUESTED (devolve comissões). */
export async function adminCancelPayout(input: {
  payoutId: string;
  adminUserId: string;
  notes?: string | undefined;
}): Promise<'ok' | 'not_found' | 'invalid_state'> {
  const payout = await prisma.affiliatePayout.findUnique({ where: { id: input.payoutId } });
  if (!payout) return 'not_found';
  if (payout.status !== 'REQUESTED') return 'invalid_state';
  await prisma.$transaction(async (tx) => {
    await tx.affiliateCommission.updateMany({
      where: { payoutId: payout.id },
      data: { payoutId: null },
    });
    await tx.affiliatePayout.update({
      where: { id: payout.id },
      data: {
        status: 'CANCELED',
        processedAt: new Date(),
        processedById: input.adminUserId,
        notes: input.notes?.trim() || 'Cancelado pelo administrador.',
      },
    });
    await tx.auditLog.create({
      data: {
        action: 'admin.payout_canceled',
        userId: input.adminUserId,
        metadata: {
          payoutId: payout.id,
          affiliateId: payout.affiliateId,
          amountCents: payout.amountCents,
        },
      },
    });
  });
  return 'ok';
}

// ─── Pagamentos (admin) ──────────────────────────────────────────────────

export async function listAdminPayments(input: {
  page: number;
  pageSize: number;
  status?: 'PAID' | 'REFUNDED' | undefined;
  q?: string | undefined;
}): Promise<{ total: number; rows: unknown[] }> {
  const where = {
    ...(input.status ? { status: input.status } : {}),
    ...(input.q ? { tenant: { name: { contains: input.q, mode: 'insensitive' as const } } } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        amountCents: true,
        status: true,
        method: true,
        paidAt: true,
        createdAt: true,
        tenant: { select: { id: true, name: true } },
        contact: { select: { name: true } },
      },
    }),
  ]);
  return { total, rows };
}

// ─── Conversas (admin) ───────────────────────────────────────────────────

export async function listAdminConversations(input: {
  page: number;
  pageSize: number;
  q?: string | undefined;
  tenantId?: string | undefined;
}): Promise<{ total: number; rows: unknown[] }> {
  const where = {
    ...(input.tenantId ? { tenantId: input.tenantId } : {}),
    // Admin vê conversas apagadas? Não — soft delete vale para todos
    // os read paths do produto (o audit registra o ato, não a conversa).
    deletedAt: null,
    ...(input.q
      ? {
          OR: [
            { contact: { name: { contains: input.q, mode: 'insensitive' as const } } },
            { lastMessagePreview: { contains: input.q, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.conversation.count({ where }),
    prisma.conversation.findMany({
      where,
      orderBy: { lastMessageAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        status: true,
        lastMessagePreview: true,
        lastMessageAt: true,
        createdAt: true,
        tenant: { select: { id: true, name: true, slug: true } },
        contact: { select: { name: true, phone: true } },
      },
    }),
  ]);
  return { total, rows };
}

// ─── Conexões WhatsApp (admin) ───────────────────────────────────────────

export async function listAdminWhatsAppConnections(input: {
  page: number;
  pageSize: number;
  q?: string | undefined;
}): Promise<{ total: number; rows: unknown[] }> {
  const where = input.q
    ? {
        OR: [
          { tenant: { name: { contains: input.q, mode: 'insensitive' as const } } },
          { displayName: { contains: input.q, mode: 'insensitive' as const } },
          { phone: { contains: input.q, mode: 'insensitive' as const } },
        ],
      }
    : {};
  const [total, rows] = await Promise.all([
    prisma.whatsAppConnection.count({ where }),
    prisma.whatsAppConnection.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      // NUNCA accessTokenEncrypted/verifyToken — display apenas (spec §31).
      select: {
        id: true,
        phoneNumberId: true,
        displayName: true,
        phone: true,
        status: true,
        tokenExpiresAt: true,
        webhookVerifiedAt: true,
        createdAt: true,
        tenant: { select: { id: true, name: true, slug: true } },
      },
    }),
  ]);
  return { total, rows };
}

// ─── Logs de auditoria ───────────────────────────────────────────────────

export async function listAdminAuditLogs(input: {
  page: number;
  pageSize: number;
  action?: string | undefined;
  userId?: string | undefined;
}): Promise<{ total: number; rows: unknown[] }> {
  const where = {
    ...(input.action ? { action: { contains: input.action, mode: 'insensitive' as const } } : {}),
    ...(input.userId ? { userId: input.userId } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        action: true,
        ip: true,
        metadata: true,
        createdAt: true,
        user: { select: { id: true, name: true, email: true } },
        tenant: { select: { id: true, name: true } },
      },
    }),
  ]);
  return { total, rows };
}

// ─── Configurações do programa (admin) ───────────────────────────────────

export async function adminUpdateAffiliateSettings(input: {
  programEnabled: boolean;
  commissionAmountCents: number;
  attributionWindowDays: number;
  minimumPayoutCents: number;
  eligiblePlanCodes: string[];
  adminUserId: string;
}): Promise<void> {
  await prisma.affiliateSettings.upsert({
    where: { id: 1 },
    update: {
      programEnabled: input.programEnabled,
      commissionAmountCents: input.commissionAmountCents,
      attributionWindowDays: input.attributionWindowDays,
      minimumPayoutCents: input.minimumPayoutCents,
      eligiblePlanCodes: input.eligiblePlanCodes,
    },
    create: { id: 1, ...input },
  });
  await prisma.auditLog.create({
    data: {
      action: 'admin.affiliate_settings_updated',
      userId: input.adminUserId,
      metadata: {
        programEnabled: input.programEnabled,
        commissionAmountCents: input.commissionAmountCents,
        attributionWindowDays: input.attributionWindowDays,
        minimumPayoutCents: input.minimumPayoutCents,
        eligiblePlanCodes: input.eligiblePlanCodes,
      },
    },
  });
}

/** Códigos de plano válidos para as settings (anti-tipografia do admin). */
export async function listPlanCodes(): Promise<string[]> {
  const plans = await prisma.plan.findMany({ select: { code: true } });
  return plans.map((plan) => plan.code);
}

// ─── FAQ de suporte (admin) ──────────────────────────────────────────────

/** Lista completa da FAQ de suporte do SaaS (ativas e inativas) para o
 * editor /admin/faq — mesma ordem que o widget mostra no painel. */
export async function listAdminSupportFaq() {
  return prisma.supportFaqItem.findMany({
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      question: true,
      answer: true,
      active: true,
      sortOrder: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

export const adminDefaults = AFFILIATE_DEFAULTS;

export function formatPriceForAdmin(cents: number): string {
  return formatPrice(cents);
}
