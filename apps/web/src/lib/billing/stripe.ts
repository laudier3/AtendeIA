import 'server-only';

import Stripe from 'stripe';
import { prisma, BillingInvoiceStatus } from '@smartatende/database';

import {
  createCommissionForSubscription,
  reverseCommissionsForSubscription,
} from '@/lib/affiliate/affiliate-core';
import { getBaseUrl } from '@/lib/email/config';
import { sendEmail } from '@/lib/email/service';
import type { EmailTemplateKey, TemplateDataMap } from '@/lib/email/templates';
import { recordWebhookEvent, webhookEventExists } from '@/lib/webhook-events';
import { pauseTenantConnections, resumeTenantConnections } from '@/lib/whatsapp/connection-pause';
import {
  markInvoiceRefunded,
  snapshotFromStripeInvoice,
  syncInvoiceRecord,
  type InvoiceSyncResult,
} from '@/lib/billing/invoice-core';

/**
 * Cobrança via Stripe (Fase 3). Regras:
 * - Cliente lazy e falha-fechada: sem STRIPE_SECRET_KEY nada funciona e o
 *   erro é honesto (spec §40 — nunca fingir sucesso).
 * - Product+Price criados sob demanda e persistidos em `Plan.stripePriceId`
 *   (spec §34: preço nunca no frontend; moeda brl, recorrência mensal).
 * - O webhook sincroniza o status REAL da assinatura (spec §13) com
 *   idempotência via WebhookEvent; nunca confia no client.
 * - AuditLog grava só event type (nunca payload/secrets, spec §31).
 * - Fase 8: e-mails de pagamento para o owner nas transições reais de
 *   status — sempre após o estado persistir e sem nunca bloquear o
 *   webhook (void + catch).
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

/** Pré-condições da troca de plano violadas (mensagem segura para o client). */
export class PlanChangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanChangeError';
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
 * Checkout de assinatura (mode subscription) EMBUTIDO na própria página
 * (ui_mode embedded_page — o cliente nunca sai do site): devolve o client_secret
 * para o `<EmbeddedCheckout/>` do @stripe/react-stripe-js. COM trial de 7
 * dias: o plano libera na hora (status trialing) e a Stripe só cobra o
 * cartão cadastrado no checkout quando o teste acaba. Cartão obrigatório
 * (payment_method_types card). Um customer por tenant (metadata tenantId,
 * persistido em Subscription.stripeCustomerId) — `client_reference_id` +
 * `subscription_data.metadata` levam o tenant ao webhook. A linha
 * Subscription nasce CANCELED (não dá acesso até o webhook confirmar — o
 * gate consulta só o status real).
 */
export async function createCheckoutSession(
  input: CreateCheckoutSessionInput,
): Promise<{ clientSecret: string }> {
  const stripe = getStripe();
  if (!stripe) throw new BillingConfigError();

  // Anti assinatura duplicada (anti cobrança dupla da MESMA competência):
  // se já existe uma subscription do tenant na Stripe e ela está VIVA,
  // um segundo checkout criaria uma 2ª assinatura cobrando mensalmente em
  // paralelo. O estado LOCAL pode estar atrasado (webhook mudo), então a
  // verdade vem da Stripe: viva → recusa; cancelada/expirada → permite.
  // Roda ANTES de qualquer escrita na Stripe (price/customer): recusa não
  // deixa resíduo e não custa chamada nenhuma além do retrieve.
  const existing = await prisma.subscription.findUnique({
    where: { tenantId: input.tenantId },
    select: { stripeCustomerId: true, stripeSubscriptionId: true },
  });
  if (existing?.stripeSubscriptionId) {
    const live = await stripe.subscriptions
      .retrieve(existing.stripeSubscriptionId)
      .catch(() => null);
    if (live && live.status !== 'canceled' && live.status !== 'incomplete_expired') {
      throw new PlanChangeError(
        'Você já possui uma assinatura ativa nesta conta. Use a seção Planos para gerenciá-la — nenhuma nova cobrança foi iniciada.',
      );
    }
  }

  const priceId = await ensurePriceForPlan(input.planId);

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
    ui_mode: 'embedded_page',
    customer: customerId,
    line_items: [{ price: priceId, quantity: 1 }],
    client_reference_id: input.tenantId,
    // {CHECKOUT_SESSION_ID} é substituído pela Stripe no redirect — a tela
    // de sucesso usa o id para PROVAR a sessão no servidor (spec §40).
    return_url: `${baseUrl}/painel/planos/checkout/sucesso?plano=${encodeURIComponent(input.planCode)}&session_id={CHECKOUT_SESSION_ID}`,
    payment_method_types: ['card'],
    // Cartões salvos do customer (ex.: os da página Cartões) aparecem no
    // topo do Checkout para seleção — filtro padrão allow_redisplay
    // 'always'. O cartão NOVO digitado aqui nasce com allow_redisplay
    // 'always' (fica salvo no customer, visível na página Cartões e em
    // próximos checkouts) e vira o método de cobrança da assinatura.
    payment_method_data: { allow_redisplay: 'always' },
    subscription_data: {
      metadata: { tenantId: input.tenantId, planCode: input.planCode },
      // Trial de 7 dias: nada é cobrado agora — a 1ª fatura real nasce
      // automaticamente no fim do teste, cobrando o cartão do checkout.
      trial_period_days: 7,
    },
  });
  if (!session.client_secret) throw new Error('Stripe não retornou o client_secret do checkout.');
  return { clientSecret: session.client_secret };
}

// ─── E-mails de pagamento (Fase 8) ───────────────────────────────

type OwnerRecipient = {
  to: string;
  name: string;
  companyName: string;
  planName: string;
  userId: string;
};

/** Owner do tenant — destinatário dos e-mails de pagamento. */
async function getTenantOwnerRecipient(tenantId: string): Promise<OwnerRecipient | null> {
  const membership = await prisma.userTenant.findFirst({
    where: { tenantId, role: 'OWNER' },
    include: {
      user: { select: { id: true, email: true, name: true } },
      tenant: { select: { name: true, plan: { select: { name: true } } } },
    },
  });
  if (!membership) return null;
  return {
    to: membership.user.email,
    name: membership.user.name,
    companyName: membership.tenant.name,
    planName: membership.tenant.plan.name,
    userId: membership.user.id,
  };
}

/**
 * E-mail de pagamento para o owner do tenant. `sendEmail` nunca lança e
 * enfileira; o `.catch` do chamador garante que NENHUMA falha (nem da
 * resolução do owner) derrube o webhook — um e-mail jamais bloqueia o
 * estado da assinatura (spec §14).
 */
async function sendOwnerPaymentEmail<K extends EmailTemplateKey>(params: {
  tenantId: string;
  build: (recipient: OwnerRecipient) => { template: K; data: TemplateDataMap[K] };
}): Promise<void> {
  const recipient = await getTenantOwnerRecipient(params.tenantId);
  if (!recipient) {
    console.warn(
      `[billing] tenant ${params.tenantId} sem OWNER — e-mail de pagamento não enviado.`,
    );
    return;
  }
  const built = params.build(recipient);
  await sendEmail({
    ...built,
    to: recipient.to,
    tenantId: params.tenantId,
    userId: recipient.userId,
  });
}

// ─── Sincronização via webhook ───────────────────────────────────

type InternalSubscriptionStatus = 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'TRIALING';

/** Status Stripe → status interno (PAST_DUE = dunning, mantém acesso). */
function mapStripeStatus(status: string): InternalSubscriptionStatus {
  switch (status) {
    case 'active':
      return 'ACTIVE';
    case 'trialing':
      return 'TRIALING';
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
  created?: number | null;
  cancel_at_period_end: boolean;
  current_period_start: number | null;
  current_period_end: number | null;
  trial_end: number | null;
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
  statusOverride?: InternalSubscriptionStatus;
  /** Ação gravada no AuditLog (webhook real vs. auto-cura por leitura). */
  auditAction?: string;
}): Promise<boolean> {
  const { tenantId, subscription: sub } = input;
  const status = input.statusOverride ?? mapStripeStatus(sub.status);

  // Eventos fora de ordem (reenvios da Stripe em paralelo): uma
  // subscription ANTIGA não pode sobrescrever o estado de uma mais nova
  // (ex.: reenvio do checkout de uma assinatura duplicada depois de a
  // atual já ter sido ativada/cancelada). Compara a criação na Stripe.
  const row = await prisma.subscription.findUnique({
    where: { tenantId },
    select: { stripeSubscriptionId: true, status: true },
  });
  if (row?.stripeSubscriptionId && row.stripeSubscriptionId !== sub.id) {
    const stripe = getStripe();
    // Fail-open: se a comparação não for possível (erro de rede, mock sem
    // retorno), o evento aplica mesmo assim — o guard só descarta quando
    // PROVA que a subscription corrente é mais nova que a do evento.
    const current = stripe
      ? await Promise.resolve(stripe.subscriptions.retrieve(row.stripeSubscriptionId)).catch(
          () => null,
        )
      : null;
    if (current && (sub.created ?? 0) < (current.created ?? 0)) {
      return false; // evento obsoleto — o estado corrente é de uma subscription mais nova
    }
  }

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

  // trialEndsAt acompanha o STATUS (não o campo): o objeto mantém trial_end
  // após o fim do trial — confiar nele reativaria o badge de teste.
  const trialEndsAt = status === 'TRIALING' ? epochToDate(sub.trial_end) : null;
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
        trialEndsAt,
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
        trialEndsAt,
        cancelAtPeriodEnd: sub.cancel_at_period_end,
        ...(canceledAt ? { canceledAt } : {}),
      },
    }),
    ...(planId !== existing?.planId
      ? [prisma.tenant.update({ where: { id: tenantId }, data: { planId } })]
      : []),
  ]);

  // Auditoria sem payload: só o tipo do evento entra na ação (spec §31).
  await prisma.auditLog.create({
    data: { action: input.auditAction ?? 'subscription.webhook', tenantId },
  });

  // Transição de status → integração WhatsApp acompanha na hora: cancelou
  // → pausa as conexões; voltou a ter plano → religa no estado anterior.
  if (status === 'CANCELED' && row?.status && row.status !== 'CANCELED') {
    await pauseTenantConnections(tenantId);
  } else if (status !== 'CANCELED' && row?.status === 'CANCELED') {
    await resumeTenantConnections(tenantId);
  }
  return true;
}

/** Intervalo mínimo entre auto-curas da MESMA assinatura (por linha). */
const SUBSCRIPTION_REFRESH_THROTTLE_MS = 5 * 60_000;

export type PlanChangeResult = {
  changed: boolean;
  /** Upgrade pago na hora (prorata) — downgrade/trial só no ciclo seguinte. */
  prorated: boolean;
  /** A troca desfez um cancelamento agendado no fim do período. */
  cancelScheduledCleared: boolean;
  targetPlanCode: string;
};

/** Status Stripe nos quais a assinatura pode trocar de plano. */
const PLAN_CHANGE_ALLOWED_STATUSES = new Set(['active', 'trialing', 'past_due']);

/**
 * Troca o plano da assinatura REAL na Stripe (Feature 4). Regras:
 * - Upgrade (preço maior): prorata criada e cobrada NA HORA
 *   (proration_behavior 'create_prorations') — o benefício libera já;
 * - Downgrade (preço menor): proration_behavior 'none' — vale a partir do
 *   PRÓXIMO ciclo (nada é cobrado agora; o período pago segue até o fim);
 * - Em TRIAL: nunca cobra (change fica para o fim do teste);
 * - Trocar de plano limpa cancel_at_period_end (intenção de continuar);
 * - O estado local é sincronizado IMEDIATAMENTE do objeto retornado
 *   (mesmo caminho da tela de sucesso) — não depende do webhook chegar;
 *   os eventos que chegarem depois são idempotentes (upsert + replay).
 */
export async function changeSubscriptionPlan(
  tenantId: string,
  targetPlanCode: string,
): Promise<PlanChangeResult> {
  const stripe = getStripe();
  if (!stripe) throw new BillingConfigError();

  const targetPlan = await prisma.plan.findUnique({ where: { code: targetPlanCode } });
  if (!targetPlan || !targetPlan.active) throw new PlanChangeError('Plano não encontrado.');

  const row = await prisma.subscription.findUnique({
    where: { tenantId },
    include: { plan: true },
  });
  if (!row?.stripeSubscriptionId || !row.stripeCustomerId) {
    throw new PlanChangeError(
      'Você ainda não tem uma assinatura ativa. Use o botão "Assinar" para começar.',
    );
  }
  if (row.plan.code === targetPlanCode) throw new PlanChangeError('Você já está neste plano.');

  const sub = await stripe.subscriptions.retrieve(row.stripeSubscriptionId);
  if (!PLAN_CHANGE_ALLOWED_STATUSES.has(sub.status)) {
    throw new PlanChangeError('A assinatura atual não permite troca de plano agora.');
  }

  const item = sub.items.data[0];
  if (!item) throw new PlanChangeError('Não foi possível identificar o item da assinatura.');

  const priceId = await ensurePriceForPlan(targetPlan.id);

  const upgrade = targetPlan.priceCents > row.plan.priceCents;
  // Trial nunca cobra na hora (a 1ª fatura real nasce no fim do teste);
  // upgrade em ACTIVE/PAST_DUE cobra a prorata imediatamente.
  const prorated = upgrade && sub.status !== 'trialing';

  const metadata = { ...(sub.metadata ?? {}) };
  metadata.tenantId = tenantId;
  metadata.planCode = targetPlanCode;

  await stripe.subscriptions.update(row.stripeSubscriptionId, {
    items: [{ id: item.id, price: priceId }],
    proration_behavior: prorated ? 'create_prorations' : 'none',
    // A troca manifesta intenção de continuar: um cancelamento agendado
    // no fim do período perde o sentido e é desfeito junto.
    cancel_at_period_end: false,
    metadata,
  });

  // Sincroniza o estado local AGORA a partir do objeto retornado — o
  // webhook pode estar atrasado/mal configurado (histórico real do
  // projeto); os eventos posteriores são idempotentes.
  const updated = await stripe.subscriptions.retrieve(row.stripeSubscriptionId);
  const applied = await applySubscriptionState({
    tenantId,
    subscription: updated as unknown as StripeSubscriptionLike,
    planCode: targetPlanCode,
    stripeCustomerId: row.stripeCustomerId,
    auditAction: 'billing.plan_changed',
  });
  if (!applied) throw new PlanChangeError('A assinatura mudou recentemente. Tente de novo.');

  return {
    changed: true,
    prorated,
    cancelScheduledCleared: row.cancelAtPeriodEnd,
    targetPlanCode,
  };
}

/**
 * Auto-cura da assinatura (independente do webhook): confere o estado
 * real na Stripe e aplica ao banco. Os gates chamam antes de responder —
 * um cancelamento feito direto no Dashboard da Stripe reflete no app em
 * minutos MESMO com o webhook atrasado ou com o endpoint errado. Regras:
 * - Só age quando a linha local ainda dá acesso (ACTIVE/TRIALING/PAST_DUE)
 *   e tem stripeSubscriptionId; CANCELED local não "ressuscita".
 * - Throttle pelo updatedAt da linha: no máximo 1 retrieve a cada 5 min.
 * - Retrieve 404 (subscription apagada na Stripe sem evento) = cancelado.
 * - Nenhuma falha derruba o gate: sem Stripe configurada ou com erro de
 *   rede, responde com o estado local (fail-open para leitura).
 * - Só mexe no ESTADO (sem e-mail de cancelamento nem reversão de
 *   comissão — isso pertence ao evento deleted, que reconcilia depois).
 */
export async function refreshSubscriptionFromStripe(tenantId: string): Promise<void> {
  try {
    const row = await prisma.subscription.findUnique({
      where: { tenantId },
      select: { stripeSubscriptionId: true, status: true, updatedAt: true },
    });
    if (!row?.stripeSubscriptionId) return; // demo/seed: sem vínculo Stripe
    if (row.status === 'CANCELED') return; // já sem acesso — nada a ganhar
    if (Date.now() - row.updatedAt.getTime() < SUBSCRIPTION_REFRESH_THROTTLE_MS) return;

    const stripe = getStripe();
    if (!stripe) return;
    const sub = await stripe.subscriptions
      .retrieve(row.stripeSubscriptionId)
      .then((subscription) => subscription as unknown as StripeSubscriptionLike | null)
      .catch((error: unknown) => {
        if ((error as { statusCode?: number } | null)?.statusCode === 404) return 'deleted';
        console.warn(
          `[billing] auto-cura: retrieve de ${row.stripeSubscriptionId} falhou (estado local mantido):`,
          error,
        );
        return null;
      });
    if (sub === null) return;

    if (sub === 'deleted') {
      // A subscription sumiu na Stripe sem evento → é cancelamento.
      await applySubscriptionState({
        tenantId,
        subscription: {
          id: row.stripeSubscriptionId,
          status: 'canceled',
          cancel_at_period_end: false,
          current_period_start: null,
          current_period_end: null,
          trial_end: null,
        },
        statusOverride: 'CANCELED',
        auditAction: 'subscription.sync',
      });
      return;
    }

    await applySubscriptionState({ tenantId, subscription: sub, auditAction: 'subscription.sync' });
  } catch (error) {
    console.error('[billing] auto-cura da assinatura falhou:', error);
  }
}

/**
 * Gancho de comissão de afiliados (spec §32): roda SEMPRE após o estado da
 * assinatura persistir. A comissão nasce de evento de pagamento VALIDADO
 * (nunca do frontend) e é idempotente por construção (referralId +
 * sourceEventId únicos) — replay de evento nunca duplica. Falha aqui NÃO
 * derruba o webhook (o estado já persistiu; reenvios/replays re-tentam a
 * comissão) e fica logada no servidor.
 */
async function runAffiliateCommissionHooks(input: {
  tenantId: string;
  sourceEventId: string;
  paymentConfirmed: boolean;
}): Promise<void> {
  try {
    const subscription = await prisma.subscription.findUnique({
      where: { tenantId: input.tenantId },
      include: { plan: { select: { code: true } } },
    });
    if (!subscription) return;
    await createCommissionForSubscription({
      subscriptionId: subscription.id,
      tenantId: input.tenantId,
      planCode: subscription.plan.code,
      sourceEventId: input.sourceEventId,
      paymentConfirmed: input.paymentConfirmed,
    });
  } catch (error) {
    console.error('[affiliate] falha ao processar comissão:', error);
  }
}

/** Estorno/cancelamento: reverte comissões ainda não pagas (nunca lança). */
async function runAffiliateReversal(tenantId: string): Promise<void> {
  try {
    const subscription = await prisma.subscription.findUnique({
      where: { tenantId },
      select: { id: true },
    });
    if (subscription) await reverseCommissionsForSubscription(subscription.id);
  } catch (error) {
    console.error('[affiliate] falha ao reverter comissões:', error);
  }
}

/**
 * Estorno/chargeback: localiza a fatura ligada ao charge (via
 * invoicePayments.list do PaymentIntent e, como fallback, varrendo as
 * faturas do customer) e marca REFUNDED no espelho — só PAID vira
 * REFUNDED, CAS (transição decidida em invoice-core). Nunca lança: falha
 * de leitura não derruba o webhook; a auto-cura da área Financeiro
 * corrige o espelho na próxima leitura.
 */
async function markRefundedInvoiceForCharge(charge: Stripe.Charge): Promise<void> {
  try {
    const stripe = getStripe();
    const invoiceIds = new Set<string>();

    if (charge.payment_intent && stripe) {
      const payments = await stripe.invoicePayments.list({
        payment: {
          payment_intent:
            typeof charge.payment_intent === 'string'
              ? charge.payment_intent
              : charge.payment_intent.id,
          type: 'payment_intent',
        },
        limit: 5,
      });
      for (const payment of payments.data) {
        const invoiceId =
          typeof payment.invoice === 'string' ? payment.invoice : payment.invoice?.id;
        if (invoiceId) invoiceIds.add(invoiceId);
      }
    }

    // Fallback: varrer as faturas do customer (caminho quando a
    // invoicePayments.list não retorna a ligação — ex.: charge antigo).
    if (invoiceIds.size === 0 && stripe) {
      const customerId = typeof charge.customer === 'string' ? charge.customer : null;
      if (customerId) {
        const invoices = await stripe.invoices.list({ customer: customerId, limit: 100 });
        for (const invoice of invoices.data) {
          const matches = (invoice.payments?.data ?? []).some(
            (payment) =>
              (typeof payment.payment.charge === 'string' &&
                payment.payment.charge === charge.id) ||
              (typeof payment.payment.payment_intent === 'string' &&
                charge.payment_intent &&
                (typeof charge.payment_intent === 'string'
                  ? charge.payment_intent
                  : charge.payment_intent.id) === payment.payment.payment_intent),
          );
          if (matches) invoiceIds.add(invoice.id);
        }
      }
    }

    for (const invoiceId of invoiceIds) {
      await markInvoiceRefunded(invoiceId);
    }
  } catch (error) {
    console.error('[billing] falha ao marcar fatura estornada no espelho:', error);
  }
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

/**
 * Aplica ao banco o estado de uma sessão de checkout COMPLETA (caminho da
 * tela de sucesso — prova forte que funciona mesmo com o webhook fora do
 * ar). Só o ESTADO da assinatura (acesso + religa conexões WhatsApp
 * pausadas): e-mails e comissões continuam exclusivos do webhook, para
 * nunca duplicar efeitos colaterais fora do evento.
 */
export async function applyCheckoutSessionState(
  session: Stripe.Checkout.Session,
): Promise<boolean> {
  const tenantId = session.client_reference_id ?? session.metadata?.tenantId ?? null;
  const subscriptionId = typeof session.subscription === 'string' ? session.subscription : null;
  if (!tenantId || !subscriptionId) return false;
  const stripe = getStripe();
  if (!stripe) throw new BillingConfigError();
  const sub = await stripe.subscriptions.retrieve(subscriptionId);
  return applySubscriptionState({
    tenantId,
    subscription: sub as unknown as StripeSubscriptionLike,
    planCode: session.metadata?.planCode ?? sub.metadata?.planCode ?? null,
    stripeCustomerId: typeof session.customer === 'string' ? session.customer : null,
    auditAction: 'subscription.checkout_success',
  });
}

export async function syncSubscriptionFromStripeEvent(
  event: StripeWebhookEvent,
): Promise<SubscriptionSyncResult> {
  if (await webhookEventExists('STRIPE', event.id)) {
    return { handled: true, replayed: true };
  }

  // Fim bem-sucedido de QUALQUER caminho: registra o evento para o
  // reenvio da Stripe virar replay (nunca antes — ver doc acima).
  const finishHandled = async (): Promise<SubscriptionSyncResult> => {
    await recordWebhookEvent('STRIPE', event.id);
    return { handled: true, replayed: false };
  };

  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.mode !== 'subscription') return finishHandled();
      const tenantId = session.client_reference_id ?? session.metadata?.tenantId ?? null;
      const subscriptionId = typeof session.subscription === 'string' ? session.subscription : null;
      if (!tenantId || !subscriptionId) {
        throw new Error(
          `checkout.session.completed sem tenant/subscription mapeáveis (${event.id}).`,
        );
      }
      // Gate de pagamento: ativa com pagamento confirmado (paid) OU com
      // trial (no_payment_required — a sessão conclui sem cobrança e a
      // subscription nasce trialing). Qualquer outro status (ex.: unpaid)
      // NÃO libera acesso — nunca fingir sucesso (spec §40).
      // Atenção: com o trial a API atual reporta 'paid' até para a fatura
      // de US$0 do dia 0 — trial real é "nenhum centavo cobrado".
      const isTrial =
        session.payment_status === 'no_payment_required' || session.amount_total === 0;
      if (session.payment_status !== 'paid' && !isTrial) {
        console.warn(
          `[billing] checkout.session.completed com payment_status=${String(session.payment_status)} — ativação ignorada (${event.id}).`,
        );
        return finishHandled();
      }
      const applied = await applyCheckoutSessionState(session);
      if (!applied) return finishHandled();
      // Fase 8: confirmação de assinatura nova (após o estado persistir).
      // No trial nada foi cobrado — o e-mail só sai quando a 1ª fatura
      // real for paga (invoice.paid com o banco ainda TRIALING, ver
      // abaixo), para não anunciar "Pagamento confirmado" sem pagamento.
      if (!isTrial) {
        void sendOwnerPaymentEmail({
          tenantId,
          build: (recipient) => ({
            template: 'subscriptionCreated',
            data: { companyName: recipient.companyName, planName: recipient.planName },
          }),
        }).catch(() => {});
      }
      // Comissão nasce de pagamento VALIDADO — no trial ainda não houve
      // pagamento, então nasce PENDING e vira AVAILABLE na 1ª invoice.paid
      // real (spec §27/§32). Cobrança imediata (upgrade sem trial pago na
      // hora) confirma direto.
      await runAffiliateCommissionHooks({
        tenantId,
        sourceEventId: event.id,
        paymentConfirmed: session.payment_status === 'paid' && (session.amount_total ?? 0) > 0,
      });
      return finishHandled();
    }

    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const sub = event.data.object as StripeSubscriptionLike;
      const tenantId = sub.metadata?.tenantId ?? null;
      if (!tenantId) throw new Error(`${event.type} sem metadata.tenantId (${event.id}).`);
      const applied = await applySubscriptionState({
        tenantId,
        subscription: sub,
        planCode: sub.metadata?.planCode ?? null,
      });
      if (!applied) return finishHandled();
      // Assinatura chegou a CANCELADO pelo evento de update → reverte as
      // comissões ainda não pagas (regra central, spec §32).
      if (mapStripeStatus(sub.status) === 'CANCELED') {
        await runAffiliateReversal(tenantId);
      }
      return finishHandled();
    }

    case 'customer.subscription.deleted': {
      const sub = event.data.object as StripeSubscriptionLike;
      const tenantId = sub.metadata?.tenantId ?? null;
      if (!tenantId) throw new Error(`${event.type} sem metadata.tenantId (${event.id}).`);
      const applied = await applySubscriptionState({
        tenantId,
        subscription: sub,
        statusOverride: 'CANCELED',
      });
      if (!applied) return finishHandled();
      // Cancelamento definitivo reverte comissões ainda não pagas.
      await runAffiliateReversal(tenantId);
      // Fase 8: aviso de cancelamento (acesso segue até o fim do período).
      void sendOwnerPaymentEmail({
        tenantId,
        build: (recipient) => ({
          template: 'subscriptionCanceled',
          data: { companyName: recipient.companyName, planName: recipient.planName },
        }),
      }).catch(() => {});
      return finishHandled();
    }

    case 'invoice.created':
    case 'invoice.finalized':
    case 'invoice.updated':
    case 'invoice.voided':
    case 'invoice.marked_uncollectible':
    case 'invoice.payment_failed':
    case 'invoice.paid': {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId = typeof invoice.customer === 'string' ? invoice.customer : null;
      if (!customerId) return finishHandled();
      const subscription = await prisma.subscription.findUnique({
        where: { stripeCustomerId: customerId },
        select: { tenantId: true, status: true },
      });
      if (!subscription) return finishHandled();
      const tenantId = subscription.tenantId;

      // Falha ATRASADA não regride fatura quitada: se a Stripe (autoridade)
      // já diz que a fatura está paga/anulada, o payment_failed é obsoleto
      // e NÃO gera PAST_DUE, e-mail nem qualquer efeito.
      if (event.type === 'invoice.payment_failed') {
        let current: Stripe.Invoice | null = null;
        const stripe = getStripe();
        if (stripe && invoice.id) {
          try {
            current = await stripe.invoices.retrieve(invoice.id);
          } catch {
            current = null;
          }
        }
        if (current && (current.status === 'paid' || current.status === 'void')) {
          console.warn(
            `[billing] invoice.payment_failed obsoleto (fatura ${invoice.id} já está ${current.status} na Stripe) — ignorado (${event.id}).`,
          );
          return finishHandled();
        }
      }

      // Espelho da fatura com transição MONOTÔNICA: paid nunca regride
      // para open/uncollectible; replay e fora-de-ordem são no-ops.
      let invoiceSync: InvoiceSyncResult | null = null;
      const snapshot = snapshotFromStripeInvoice(invoice);
      if (snapshot) {
        invoiceSync = await syncInvoiceRecord(tenantId, snapshot);
      }

      if (event.type === 'invoice.payment_failed') {
        // A transição foi ignorada porque a fatura já estava QUITADA (ou
        // estornada) no espelho: evento obsoleto — a mensalidade segue
        // reconhecida como paga e NADA volta a cobrá-la.
        if (
          invoiceSync &&
          (invoiceSync.status === BillingInvoiceStatus.PAID ||
            invoiceSync.status === BillingInvoiceStatus.REFUNDED)
        ) {
          console.warn(
            `[billing] invoice.payment_failed de fatura já ${invoiceSync.status} (${invoice.id}) — ignorado (${event.id}).`,
          );
          return finishHandled();
        }
        // Dunning legítimo: a competência segue REALMENTE em aberto na
        // Stripe → PAST_DUE (mantém acesso; a política de retry da Stripe
        // continua valendo porque a fatura não foi quitada).
        const status = 'PAST_DUE' as const;
        const previousStatus = subscription.status;
        if (previousStatus !== status) {
          await prisma.subscription.update({
            where: { tenantId },
            data: { status },
          });
          await prisma.auditLog.create({
            data: { action: 'subscription.webhook', tenantId },
          });

          // Fase 8: e-mail de falha apenas na TRANSIÇÃO real (a guarda
          // acima também blinda invoice repetida/replay).
          void sendOwnerPaymentEmail({
            tenantId,
            build: (recipient) => ({
              template: 'paymentFailed',
              data: {
                companyName: recipient.companyName,
                planName: recipient.planName,
                manageLink: `${getBaseUrl()}/painel`,
              },
            }),
          }).catch(() => {});
        }
        return finishHandled();
      }

      if (event.type === 'invoice.paid') {
        // Guarda do trial: a fatura de US$0 do dia 0 dispara invoice.paid
        // com a subscription em trialing — sem o guard viraria ACTIVE e
        // confirmaria comissão de afiliado indevidamente. O guard é o VALOR
        // da fatura (nunca o status): a 1ª fatura REAL do pós-trial pode
        // chegar ANTES do customer.subscription.updated (banco ainda
        // TRIALING) e precisa processar do mesmo jeito.
        if (invoice.amount_due === 0) return finishHandled();

        // Pagamento confirmado → ACTIVE. A transição também zera
        // trialEndsAt — fatura de valor real só existe depois do fim do
        // trial (o update da subscription pode chegar depois; confiar no
        // valor, nunca no campo trial_end).
        const status = 'ACTIVE' as const;
        const previousStatus = subscription.status;
        if (previousStatus !== status) {
          await prisma.subscription.update({
            where: { tenantId },
            data: { status, trialEndsAt: null },
          });
          await prisma.auditLog.create({
            data: { action: 'subscription.webhook', tenantId },
          });

          if (previousStatus === 'PAST_DUE') {
            // Renovação paga: fatura quitada após dunning.
            void sendOwnerPaymentEmail({
              tenantId,
              build: (recipient) => ({
                template: 'subscriptionRenewed',
                data: { companyName: recipient.companyName, planName: recipient.planName },
              }),
            }).catch(() => {});
          } else if (previousStatus === 'TRIALING') {
            // 1ª cobrança real pós-trial: é a confirmação de pagamento da
            // assinatura — o checkout com trial não cobrou nada na hora.
            void sendOwnerPaymentEmail({
              tenantId,
              build: (recipient) => ({
                template: 'subscriptionCreated',
                data: { companyName: recipient.companyName, planName: recipient.planName },
              }),
            }).catch(() => {});
          } else if (previousStatus === 'CANCELED') {
            // Pagou sem checkout (ex.: retomada via fatura) — mesma mensagem
            // de assinatura nova do checkout. ACTIVE → nada (o checkout já
            // avisou — evita duplicar).
            void sendOwnerPaymentEmail({
              tenantId,
              build: (recipient) => ({
                template: 'subscriptionCreated',
                data: { companyName: recipient.companyName, planName: recipient.planName },
              }),
            }).catch(() => {});
          }
        }

        // Pagamento confirmado: comissão PENDING → AVAILABLE (ou nasce
        // AVAILABLE se o checkout não passou por aqui — retomada via
        // fatura). Idempotente por construção; nunca derruba o webhook.
        await runAffiliateCommissionHooks({
          tenantId,
          sourceEventId: event.id,
          paymentConfirmed: true,
        });
        return finishHandled();
      }

      // created/finalized/updated/voided/uncollectible: só o espelho —
      // nenhum efeito de status de assinatura (o subscription.updated é
      // quem decide o estado da assinatura).
      return finishHandled();
    }

    case 'charge.refunded': {
      // Estorno: 1) marca a fatura correspondente como REFUNDED no espelho
      // (estado financeiro real — e nunca re-cobra em silêncio);
      // 2) reverte comissões ainda não pagas da assinatura do cliente
      // (comissões PAGAS permanecem — cobrança retroativa é contábil,
      // nunca apaga comissão — spec §32).
      const charge = event.data.object as Stripe.Charge;
      const customerId = typeof charge.customer === 'string' ? charge.customer : null;
      if (customerId) {
        const subscription = await prisma.subscription.findUnique({
          where: { stripeCustomerId: customerId },
          select: { tenantId: true },
        });
        if (subscription) {
          await markRefundedInvoiceForCharge(charge);
          await runAffiliateReversal(subscription.tenantId);
        }
      }
      return finishHandled();
    }

    case 'charge.dispute.created':
    case 'charge.dispute.closed': {
      // Chargeback: reverte comissões ainda não pagas (spec §32). O objeto
      // Dispute não carrega o customer — busca o charge na API e mapeia por
      // stripeCustomerId. Falha aqui NUNCA derruba o webhook (replays da
      // Stripe re-tentam a reversão).
      const dispute = event.data.object as Stripe.Dispute;
      const chargeId = typeof dispute.charge === 'string' ? dispute.charge : null;
      if (!chargeId) return finishHandled();
      try {
        const stripe = getStripe();
        const charge = stripe ? await stripe.charges.retrieve(chargeId) : null;
        const customerId = typeof charge?.customer === 'string' ? charge.customer : null;
        if (customerId) {
          const subscription = await prisma.subscription.findUnique({
            where: { stripeCustomerId: customerId },
            select: { tenantId: true },
          });
          if (subscription) await runAffiliateReversal(subscription.tenantId);
        }
      } catch (error) {
        console.error('[affiliate] falha ao tratar disputa de cobrança:', error);
      }
      return finishHandled();
    }

    default:
      // Evento desconhecido: ack (registrado) — nunca falha o webhook.
      return finishHandled();
  }
}
