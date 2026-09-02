import 'server-only';

import Stripe from 'stripe';
import { prisma } from '@atendeia/database';

import { recordWebhookEvent } from '@/lib/webhook-events';

/**
 * Cobrança via Stripe (Fase 3). Regras:
 * - Cliente lazy e falha-fechada: sem STRIPE_SECRET_KEY nada funciona e o
 *   erro é honesto (spec §40 — nunca fingir sucesso).
 * - Product+Price criados sob demanda e persistidos em `Plan.stripePriceId`
 *   (spec §34: preço nunca no frontend; moeda brl, recorrência mensal).
 * - O webhook sincroniza o status REAL da assinatura (spec §13) com
 *   idempotência via WebhookEvent; nunca confia no client.
 * - AuditLog grava só event type (nunca payload/secrets, spec §31).
 */

/** STRIPE_SECRET_KEY ausente → operação de cobrança bloqueada. */
export class BillingConfigError extends Error {
  constructor() {
    super(
      'Stripe não está configurada no servidor (STRIPE_SECRET_KEY). Configure antes de assinar um plano.',
    );
    this.name = 'BillingConfigError';
  }
}

let stripeClient: Stripe | null = null;

/** Cliente Stripe lazy — null (falha-fechada) sem chave no servidor. */
export function getStripe(): Stripe | null {
  if (!stripeClient) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) return null;
    stripeClient = new Stripe(key);
  }
  return stripeClient;
}

/**
 * Garante que o plano tem um Price recorrente na Stripe e persiste o ID.
 * Idempotente: atualização condicional em `stripePriceId: null` — corrida
 * entre dois checkouts simultâneos reusa o price do vencedor.
 */
export async function ensurePriceForPlan(planId: string): Promise<string> {
  const stripe = getStripe();
  if (!stripe) throw new BillingConfigError();

  const plan = await prisma.plan.findUnique({ where: { id: planId } });
  if (!plan) throw new Error('Plano não encontrado.');
  if (plan.stripePriceId) return plan.stripePriceId;

  const product = await stripe.products.create({
    name: plan.name,
    metadata: { planCode: plan.code },
  });
  const price = await stripe.prices.create({
    product: product.id,
    unit_amount: plan.priceCents,
    currency: plan.currency.toLowerCase(),
    recurring: { interval: 'month' },
    metadata: { planCode: plan.code },
  });

  const claimed = await prisma.plan.updateMany({
    where: { id: planId, stripePriceId: null },
    data: { stripePriceId: price.id },
  });
  if (claimed.count === 1) return price.id;

  const refreshed = await prisma.plan.findUniqueOrThrow({ where: { id: planId } });
  if (!refreshed.stripePriceId) throw new Error('Falha ao persistir o preço do plano na Stripe.');
  return refreshed.stripePriceId;
}

export type CreateCheckoutSessionInput = {
  tenantId: string;
  userEmail: string;
  planId: string;
  planCode: string;
};

/**
 * Checkout de assinatura (mode subscription). Um customer por tenant
 * (metadata tenantId, persistido em Subscription.stripeCustomerId) —
 * `client_reference_id` + `subscription_data.metadata` levam o tenant ao
 * webhook. A linha Subscription nasce CANCELED (não dá acesso até o
 * webhook confirmar — o gate consulta só o status real).
 */
export async function createCheckoutSession(input: CreateCheckoutSessionInput): Promise<string> {
  const stripe = getStripe();
  if (!stripe) throw new BillingConfigError();

  const priceId = await ensurePriceForPlan(input.planId);

  const existing = await prisma.subscription.findUnique({
    where: { tenantId: input.tenantId },
    select: { stripeCustomerId: true },
  });

  let customerId = existing?.stripeCustomerId;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: input.userEmail,
      metadata: { tenantId: input.tenantId },
    });
    customerId = customer.id;
  }

  // Guarda o customer ANTES do checkout (reuso em upgrades; status fica
  // como está se já existir assinatura, senão nasce CANCELED).
  await prisma.subscription.upsert({
    where: { tenantId: input.tenantId },
    create: {
      tenantId: input.tenantId,
      planId: input.planId,
      status: 'CANCELED',
      stripeCustomerId: customerId,
    },
    update: { stripeCustomerId: customerId },
  });

  const baseUrl = process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? '';
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    line_items: [{ price: priceId, quantity: 1 }],
    client_reference_id: input.tenantId,
    success_url: `${baseUrl}/painel?checkout=ok`,
    cancel_url: `${baseUrl}/painel?checkout=cancelado`,
    subscription_data: {
      metadata: { tenantId: input.tenantId, planCode: input.planCode },
    },
  });
  if (!session.url) throw new Error('Stripe não retornou a URL de checkout.');
  return session.url;
}

// ─── Sincronização via webhook ───────────────────────────────────

/** Status Stripe → status interno (PAST_DUE = dunning, mantém acesso). */
function mapStripeStatus(status: string): 'ACTIVE' | 'PAST_DUE' | 'CANCELED' {
  switch (status) {
    case 'active':
    case 'trialing':
      return 'ACTIVE';
    case 'past_due':
    case 'unpaid':
    case 'paused':
      return 'PAST_DUE';
    default:
      return 'CANCELED';
  }
}

type StripeSubscriptionLike = {
  id: string;
  status: string;
  cancel_at_period_end: boolean;
  current_period_start: number | null;
  current_period_end: number | null;
  metadata?: Record<string, string> | null;
};

function epochToDate(epoch: number | null): Date | null {
  return epoch ? new Date(epoch * 1000) : null;
}

/**
 * Aplica o estado de uma Subscription da Stripe ao banco (upsert — uma
 * linha por tenant) e atualiza `Tenant.planId` quando o plano assinado
 * difere do exibido (upgrade via webhook).
 */
async function applySubscriptionState(input: {
  tenantId: string;
  subscription: StripeSubscriptionLike;
  planCode?: string | null;
  stripeCustomerId?: string | null;
  statusOverride?: 'ACTIVE' | 'PAST_DUE' | 'CANCELED';
}): Promise<void> {
  const { tenantId, subscription: sub } = input;
  const status = input.statusOverride ?? mapStripeStatus(sub.status);

  const existing = await prisma.subscription.findUnique({
    where: { tenantId },
    select: { planId: true },
  });

  let planId = existing?.planId ?? null;
  if (input.planCode) {
    const plan = await prisma.plan.findUnique({ where: { code: input.planCode } });
    if (plan) planId = plan.id;
  }
  if (!planId) throw new Error(`Sem plano mapeável para o evento do tenant ${tenantId}.`);

  const canceledAt = status === 'CANCELED' ? new Date() : null;
  await prisma.$transaction([
    prisma.subscription.upsert({
      where: { tenantId },
      create: {
        tenantId,
        planId,
        status,
        ...(input.stripeCustomerId ? { stripeCustomerId: input.stripeCustomerId } : {}),
        stripeSubscriptionId: sub.id,
        currentPeriodStart: epochToDate(sub.current_period_start),
        currentPeriodEnd: epochToDate(sub.current_period_end),
        cancelAtPeriodEnd: sub.cancel_at_period_end,
        ...(canceledAt ? { canceledAt } : {}),
      },
      update: {
        planId,
        status,
        ...(input.stripeCustomerId ? { stripeCustomerId: input.stripeCustomerId } : {}),
        stripeSubscriptionId: sub.id,
        currentPeriodStart: epochToDate(sub.current_period_start),
        currentPeriodEnd: epochToDate(sub.current_period_end),
        cancelAtPeriodEnd: sub.cancel_at_period_end,
        ...(canceledAt ? { canceledAt } : {}),
      },
    }),
    ...(planId !== existing?.planId
      ? [prisma.tenant.update({ where: { id: tenantId }, data: { planId } })]
      : []),
  ]);

  // Auditoria sem payload: só o tipo do evento entra na ação (spec §31).
  await prisma.auditLog.create({ data: { action: 'subscription.webhook', tenantId } });
}

export type StripeWebhookEvent = {
  id: string;
  type: string;
  data: { object: unknown };
};

export type SubscriptionSyncResult = { handled: boolean; replayed: boolean };

/**
 * Processa um evento da Stripe de forma idempotente:
 * 1. replay (já registrado) → ack sem reprocessar;
 * 2. aplica o estado real (upserts idempotentes);
 * 3. registra o evento DEPOIS do sucesso — falha no meio não registra,
 *    então o reenvio da Stripe reprocessa em vez de ser engolido.
 */
export async function syncSubscriptionFromStripeEvent(
  event: StripeWebhookEvent,
): Promise<SubscriptionSyncResult> {
  const replayed = !(await recordWebhookEvent('STRIPE', event.id));
  if (replayed) return { handled: true, replayed: true };

  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.mode !== 'subscription') return { handled: true, replayed: false };
      const tenantId = session.client_reference_id ?? session.metadata?.tenantId ?? null;
      const subscriptionId = typeof session.subscription === 'string' ? session.subscription : null;
      if (!tenantId || !subscriptionId) {
        throw new Error(
          `checkout.session.completed sem tenant/subscription mapeáveis (${event.id}).`,
        );
      }
      const stripe = getStripe();
      if (!stripe) throw new BillingConfigError();
      const sub = await stripe.subscriptions.retrieve(subscriptionId);
      await applySubscriptionState({
        tenantId,
        subscription: sub as unknown as StripeSubscriptionLike,
        planCode: session.metadata?.planCode ?? sub.metadata?.planCode ?? null,
        stripeCustomerId: typeof session.customer === 'string' ? session.customer : null,
      });
      return { handled: true, replayed: false };
    }

    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const sub = event.data.object as StripeSubscriptionLike;
      const tenantId = sub.metadata?.tenantId ?? null;
      if (!tenantId) throw new Error(`${event.type} sem metadata.tenantId (${event.id}).`);
      await applySubscriptionState({
        tenantId,
        subscription: sub,
        planCode: sub.metadata?.planCode ?? null,
      });
      return { handled: true, replayed: false };
    }

    case 'customer.subscription.deleted': {
      const sub = event.data.object as StripeSubscriptionLike;
      const tenantId = sub.metadata?.tenantId ?? null;
      if (!tenantId) throw new Error(`${event.type} sem metadata.tenantId (${event.id}).`);
      await applySubscriptionState({
        tenantId,
        subscription: sub,
        statusOverride: 'CANCELED',
      });
      return { handled: true, replayed: false };
    }

    case 'invoice.payment_failed':
    case 'invoice.paid': {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId = typeof invoice.customer === 'string' ? invoice.customer : null;
      if (!customerId) return { handled: true, replayed: false };
      const subscription = await prisma.subscription.findUnique({
        where: { stripeCustomerId: customerId },
        select: { tenantId: true, status: true },
      });
      // Dunning: pagamento falhou → PAST_DUE (mantém acesso); pago → ACTIVE.
      if (subscription) {
        const status = event.type === 'invoice.payment_failed' ? 'PAST_DUE' : 'ACTIVE';
        if (subscription.status !== status) {
          await prisma.subscription.update({
            where: { tenantId: subscription.tenantId },
            data: { status },
          });
          await prisma.auditLog.create({
            data: { action: 'subscription.webhook', tenantId: subscription.tenantId },
          });
        }
      }
      return { handled: true, replayed: false };
    }

    default:
      // Evento desconhecido: ack (registrado) — nunca falha o webhook.
      return { handled: true, replayed: false };
  }
}
