import 'server-only';

import Stripe from 'stripe';
import { prisma, BillingInvoiceStatus } from '@smartatende/database';

import { BillingConfigError, getStripe } from '@/lib/billing/stripe';
import {
  claimInvoiceChargeLease,
  getInvoiceChargeAttemptCount,
  INVOICE_CHARGE_LEASE_MS,
  releaseInvoiceChargeLease,
  snapshotFromStripeInvoice,
  syncInvoiceRecord,
} from '@/lib/billing/invoice-core';
import { ACTIVE_SUBSCRIPTION_STATUSES } from '@/lib/subscription-core';

/**
 * Cartões salvos, pagamento imediato e cancelamento no fim do período
 * (Fase 11 — área Financeiro). Regras:
 * - O customer Stripe é UM por tenant e vem SEMPRE do banco
 *   (Subscription.stripeCustomerId) — nunca de parâmetro do client.
 * - Cartão de outro customer nunca é tocado (verificação de posse em toda
 *   operação — spec §31: auditoria sem payload, erro honesto).
 * - "Pagar agora" cobra o cartão escolhido off-session REUSANDO o fluxo
 *   real de fatura da Stripe: o webhook existente (invoice.paid /
 *   customer.subscription.updated) é quem vira o status — a lib nunca
 *   inventa estado (spec §40: nunca fingir sucesso).
 * - Cancelar = cancel_at_period_end na Stripe; o flag é persistido aqui na
 *   hora e o webhook (customer.subscription.updated) grava o mesmo valor
 *   depois — idempotente por construção.
 */

export type TenantCard = {
  id: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  isDefault: boolean;
};

export type PayNowFailureCode =
  'NO_SUBSCRIPTION' | 'FOREIGN_CARD' | 'DECLINED' | 'NOTHING_TO_PAY' | 'PAYMENT_IN_PROGRESS';

export type PayNowResult = { ok: true } | { ok: false; code: PayNowFailureCode; message: string };

/** Cartão não pertence ao customer do tenant (ou não existe). */
export class ForeignCardError extends Error {
  constructor() {
    super('Este cartão não pertence à sua conta.');
    this.name = 'ForeignCardError';
  }
}

/** Remoção bloqueada: cartão padrão de uma assinatura ativa. */
export class DefaultCardBlockedError extends Error {
  constructor() {
    super(
      'Este é o cartão padrão da assinatura. Defina outro cartão como padrão antes de removê-lo.',
    );
    this.name = 'DefaultCardBlockedError';
  }
}

/** Cadastro de cartão não confirmado na Stripe (400). */
export class CardSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CardSetupError';
  }
}

/** Customer Stripe do tenant, direto do banco — null se nunca assinou. */
export async function getTenantStripeCustomerId(tenantId: string): Promise<string | null> {
  const subscription = await prisma.subscription.findUnique({
    where: { tenantId },
    select: { stripeCustomerId: true },
  });
  return subscription?.stripeCustomerId ?? null;
}

/** Default do customer (invoice_settings) em forma de string id ou null. */
function customerDefaultPaymentMethodId(customer: Stripe.Customer): string | null {
  const value = customer.invoice_settings?.default_payment_method;
  return typeof value === 'string' ? value : (value?.id ?? null);
}

/** Verifica que o cartão existe e é do customer — base de toda operação. */
async function assertCardOwnership(
  stripe: Stripe,
  customerId: string,
  pmId: string,
): Promise<Stripe.PaymentMethod> {
  let method: Stripe.PaymentMethod;
  try {
    method = await stripe.paymentMethods.retrieve(pmId);
  } catch {
    throw new ForeignCardError();
  }
  if (typeof method.customer !== 'string' || method.customer !== customerId) {
    throw new ForeignCardError();
  }
  return method;
}

/**
 * Cartões salvos do customer (bandeira, 4 dígitos, validade e padrão).
 * Falha de configuração propaga como BillingConfigError — a rota devolve
 * o erro honesto em pt-BR.
 */
export async function listTenantCards(customerId: string): Promise<TenantCard[]> {
  const stripe = getStripe();
  if (!stripe) throw new BillingConfigError();

  const [methods, customer] = await Promise.all([
    stripe.paymentMethods.list({ customer: customerId, type: 'card', limit: 100 }),
    stripe.customers.retrieve(customerId),
  ]);
  const defaultId = customerDefaultPaymentMethodId(customer as Stripe.Customer);

  return methods.data.map((method) => ({
    id: method.id,
    brand: method.card?.brand ?? 'card',
    last4: method.card?.last4 ?? '',
    expMonth: method.card?.exp_month ?? 0,
    expYear: method.card?.exp_year ?? 0,
    isDefault: method.id === defaultId,
  }));
}

/** SetupIntent para o PaymentElement cadastrar um cartão novo (off-session). */
export async function createSetupIntent(customerId: string): Promise<{ clientSecret: string }> {
  const stripe = getStripe();
  if (!stripe) throw new BillingConfigError();

  const setupIntent = await stripe.setupIntents.create({
    customer: customerId,
    payment_method_types: ['card'],
    usage: 'off_session',
    // allow_redisplay 'always' faz o cartão aparecer para seleção em
    // checkouts futuros (filtro padrão do Checkout é justamente 'always').
    payment_method_data: { type: 'card', allow_redisplay: 'always' },
  });
  if (!setupIntent.client_secret) {
    throw new Error('Stripe não retornou o client_secret do SetupIntent.');
  }
  return { clientSecret: setupIntent.client_secret };
}

/**
 * Confirma no SERVIDOR o SetupIntent concluído no client: exige que a
 * Stripe o considere succeeded, que seja do customer do tenant e que o
 * método seja cartão. Primeiro cartão (customer sem padrão) vira padrão.
 */
export async function finalizeCardSetup(
  customerId: string,
  setupIntentId: string,
): Promise<{ card: TenantCard; becameDefault: boolean }> {
  const stripe = getStripe();
  if (!stripe) throw new BillingConfigError();

  const setupIntent = await stripe.setupIntents.retrieve(setupIntentId);
  if (
    typeof setupIntent.customer !== 'string' ||
    setupIntent.customer !== customerId ||
    setupIntent.status !== 'succeeded'
  ) {
    throw new CardSetupError('Cadastro de cartão não confirmado. Tente novamente.');
  }
  const pmId = typeof setupIntent.payment_method === 'string' ? setupIntent.payment_method : null;
  if (!pmId) throw new CardSetupError('Cartão não encontrado no cadastro. Tente novamente.');

  const method = await assertCardOwnership(stripe, customerId, pmId);
  if (method.type !== 'card' || !method.card) {
    throw new CardSetupError('O método cadastrado não é um cartão.');
  }

  let becameDefault = false;
  const customer = (await stripe.customers.retrieve(customerId)) as Stripe.Customer;
  if (!customerDefaultPaymentMethodId(customer)) {
    await stripe.customers.update(customerId, {
      invoice_settings: { default_payment_method: pmId },
    });
    becameDefault = true;
  }

  return {
    card: {
      id: method.id,
      brand: method.card.brand,
      last4: method.card.last4,
      expMonth: method.card.exp_month,
      expYear: method.card.exp_year,
      isDefault: becameDefault,
    },
    becameDefault,
  };
}

/** Define o cartão padrão do customer E da assinatura ativa da Stripe. */
export async function setDefaultCard(customerId: string, pmId: string): Promise<void> {
  const stripe = getStripe();
  if (!stripe) throw new BillingConfigError();

  await assertCardOwnership(stripe, customerId, pmId);
  await stripe.customers.update(customerId, {
    invoice_settings: { default_payment_method: pmId },
  });

  // A assinatura da Stripe tem o PRÓPRIO default (definido no checkout) —
  // sem atualizá-lo, a renovação continuaria cobrando o cartão antigo.
  const subscription = await prisma.subscription.findUnique({
    where: { stripeCustomerId: customerId },
    select: { stripeSubscriptionId: true },
  });
  if (subscription?.stripeSubscriptionId) {
    await stripe.subscriptions.update(subscription.stripeSubscriptionId, {
      default_payment_method: pmId,
    });
  }
}

/**
 * Remove um cartão. BLOQUEIA o padrão de uma assinatura ativa (a Stripe
 * também bloqueia — o erro daqui é honesto e antecipado). Se o removido
 * era o padrão de um customer sem assinatura ativa, limpa o apontador.
 */
export async function detachCard(customerId: string, pmId: string): Promise<void> {
  const stripe = getStripe();
  if (!stripe) throw new BillingConfigError();

  await assertCardOwnership(stripe, customerId, pmId);

  const customer = (await stripe.customers.retrieve(customerId)) as Stripe.Customer;
  const defaultId = customerDefaultPaymentMethodId(customer);

  const subscription = await prisma.subscription.findUnique({
    where: { stripeCustomerId: customerId },
    select: { status: true },
  });
  const subActive =
    subscription !== null && ACTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status);
  if (subActive && pmId === defaultId) {
    throw new DefaultCardBlockedError();
  }

  await stripe.paymentMethods.detach(pmId);

  if (defaultId === pmId) {
    await stripe.customers.update(customerId, {
      invoice_settings: { default_payment_method: '' },
    });
  }
}

/** Mensagem pt-BR para um declínio de cartão (StripeCardError ou last_payment_error). */
function stripeCardErrorToMessage(error: {
  code?: string | null;
  decline_code?: string | null;
}): string {
  // decline_code é mais específico (motivo do banco); code é o genérico.
  const reason = error.decline_code ?? error.code ?? '';
  switch (reason) {
    case 'insufficient_funds':
      return 'Saldo insuficiente neste cartão.';
    case 'expired_card':
      return 'Este cartão está vencido.';
    case 'incorrect_cvc':
    case 'invalid_cvc':
      return 'Código de segurança (CVC) incorreto.';
    case 'processing_error':
      return 'Falha de processamento na operadora. Tente novamente em instantes.';
    case 'card_declined':
      return 'Cartão recusado pela operadora. Confira os dados ou use outro cartão.';
    default:
      return 'Pagamento recusado. Verifique os dados do cartão e tente novamente.';
  }
}

/**
 * Cobra o cartão escolhido na hora ("pagar quando quiser") — anti
 * cobrança duplicada por construção:
 *
 * 1. A fatura alvo é SEMPRE a fatura aberta da ASSINATURA do tenant
 *    (nunca uma fatura aleatória do customer nem uma cobrança paralela) —
 *    a Stripe só tem UMA fatura por competência por assinatura, então
 *    quitar a fatura é quitar a competência inteira.
 * 2. Antes de cobrar, verifica a competência nas DUAS fontes: a fatura na
 *    Stripe (autoridade) e o espelho local (imediato) — fatura já quitada
 *    ou estornada NÃO recebe nova tentativa (NOTHING_TO_PAY).
 * 3. Concorrência: só UMA tentativa por fatura por vez (lease CAS no
 *    espelho); clique duplo/requisições simultâneas → PAYMENT_IN_PROGRESS.
 * 4. Idempotência: a chave da Stripe = fatura + cartão + nº da tentativa
 *    — repetir a MESMA tentativa não cria cobrança nova; recusou, o
 *    usuário pode tentar de novo (tentativa nova = chave nova) e a
 *    política de retry da própria Stripe segue valendo.
 * 5. Só confirma com a Stripe: paga é ok (e o espelho marca PAID); aberta
 *    é DECLINED com o motivo real. Erro de rede NUNCA vira "pago".
 *
 * TRIALING sem fatura aberta: encerra o trial agora (com o cartão como
 * padrão) — a Stripe gera a fatura da competência e tenta na hora. O
 * ciclo da assinatura NÃO muda: nada aqui altera current_period_end.
 */
export async function payNowWithCard(tenantId: string, pmId: string): Promise<PayNowResult> {
  const stripe = getStripe();
  if (!stripe) throw new BillingConfigError();

  const subscription = await prisma.subscription.findUnique({
    where: { tenantId },
    select: { stripeCustomerId: true, stripeSubscriptionId: true, status: true },
  });
  if (!subscription?.stripeCustomerId || !subscription.stripeSubscriptionId) {
    return {
      ok: false,
      code: 'NO_SUBSCRIPTION',
      message: 'Nenhuma assinatura para pagar. Assine um plano primeiro.',
    };
  }
  const customerId = subscription.stripeCustomerId;
  const subscriptionId = subscription.stripeSubscriptionId;

  try {
    await assertCardOwnership(stripe, customerId, pmId);
  } catch (error) {
    if (error instanceof ForeignCardError)
      return { ok: false, code: 'FOREIGN_CARD', message: error.message };
    throw error;
  }

  // 1. Fatura aberta da ASSINATURA (escopo pela subscription — nunca por
  //    customer solto, para não tocar fatura de outra assinatura/competência).
  const listOpenInvoice = async (): Promise<Stripe.Invoice | null> => {
    const response = await stripe.invoices.list({
      subscription: subscriptionId,
      status: 'open',
      limit: 1,
    });
    return response?.data?.[0] ?? null;
  };
  let invoice: Stripe.Invoice | null = await listOpenInvoice();

  // 2. TRIALING sem fatura aberta: encerra o trial agora. A Stripe gera a
  //    fatura da competência e tenta a cobrança na hora com o cartão
  //    escolhido (o ciclo da assinatura NÃO muda). A fatura resultante é a
  //    CONFIRMAÇÃO: paga é sucesso real; aberta é declínio mapeado.
  if (!invoice && subscription.status === 'TRIALING') {
    try {
      const updated = await stripe.subscriptions.update(
        subscriptionId,
        {
          trial_end: 'now',
          proration_behavior: 'none',
          default_payment_method: pmId,
        },
        // Idempotente: requisições repetidas do MESMO encerramento não
        // criam faturas nem cobranças novas.
        { idempotencyKey: `trial-end:${subscriptionId}` },
      );
      const invoiceId =
        typeof updated.latest_invoice === 'string'
          ? updated.latest_invoice
          : (updated.latest_invoice?.id ?? null);
      if (invoiceId) invoice = await stripe.invoices.retrieve(invoiceId);

      if (invoice?.status === 'paid') {
        // Cobrança da 1ª mensalidade confirmada AGORA — não é "nada a
        // pagar" (foi paga nesta chamada).
        const paidSnapshot = snapshotFromStripeInvoice(invoice);
        if (paidSnapshot) await syncInvoiceRecord(tenantId, paidSnapshot);
        return { ok: true };
      }
      if (invoice?.status === 'open') {
        return declinedFromInvoice(invoice);
      }
    } catch (error) {
      if (error instanceof Stripe.errors.StripeCardError) {
        return { ok: false, code: 'DECLINED', message: stripeCardErrorToMessage(error) };
      }
      if (error instanceof Stripe.errors.StripeInvalidRequestError) {
        // Trial já encerrado (race com o webhook): recai na fatura aberta.
        invoice = await listOpenInvoice();
      } else {
        throw error;
      }
    }
  }

  if (!invoice) {
    return {
      ok: false,
      code: 'NOTHING_TO_PAY',
      message: 'Nada a pagar agora — sua assinatura está em dia.',
    };
  }

  // 3. Competência já quitada? Fonte 1: a própria fatura na Stripe.
  if (invoice.status === 'paid') {
    const paidSnapshot = snapshotFromStripeInvoice(invoice);
    if (paidSnapshot) await syncInvoiceRecord(tenantId, paidSnapshot);
    return {
      ok: false,
      code: 'NOTHING_TO_PAY',
      message: 'Esta mensalidade já foi paga — nenhuma nova cobrança será feita.',
    };
  }
  // Fonte 2: o espelho local (imediato — cobre webhook atrasado).
  const mirror = await prisma.billingInvoice.findUnique({
    where: { stripeInvoiceId: invoice.id },
    select: { status: true },
  });
  if (
    mirror &&
    (mirror.status === BillingInvoiceStatus.PAID ||
      mirror.status === BillingInvoiceStatus.REFUNDED ||
      mirror.status === BillingInvoiceStatus.VOID)
  ) {
    return {
      ok: false,
      code: 'NOTHING_TO_PAY',
      message: 'Esta mensalidade já foi paga — nenhuma nova cobrança será feita.',
    };
  }
  // Espelho reflete a realidade OPEN antes da tentativa (a linha nasce
  // aqui se o webhook ainda não a criou — transição monotônica, então
  // escrever "open" nunca regride uma fatura quitada).
  const openSnapshot = snapshotFromStripeInvoice(invoice);
  if (openSnapshot) await syncInvoiceRecord(tenantId, openSnapshot);

  // 4. Anti-concorrência: só UMA tentativa desta fatura por vez (CAS).
  if (!(await claimInvoiceChargeLease(invoice.id, INVOICE_CHARGE_LEASE_MS))) {
    return {
      ok: false,
      code: 'PAYMENT_IN_PROGRESS',
      message:
        'Já existe uma cobrança em processamento para esta mensalidade. Aguarde a confirmação antes de tentar de novo.',
    };
  }

  try {
    const attempt = await getInvoiceChargeAttemptCount(invoice.id);
    const paid = await stripe.invoices.pay(
      invoice.id,
      { payment_method: pmId, off_session: true },
      // Idempotência: repetir a MESMA tentativa (mesma chave) nunca cria
      // cobrança nova; tentar de novo após recusa é um novo attempt.
      { idempotencyKey: `pay-now:${invoice.id}:${pmId}:${attempt}` },
    );
    // A Stripe devolve a fatura paga: confirmação direta, sem segunda
    // leitura (o webhook continua dono da persistência definitiva).
    await releaseInvoiceChargeLease(invoice.id);
    const paidSnapshot = snapshotFromStripeInvoice(paid);
    if (paidSnapshot) await syncInvoiceRecord(tenantId, paidSnapshot);
    return { ok: true };
  } catch (error) {
    if (error instanceof Stripe.errors.StripeCardError) {
      await releaseInvoiceChargeLease(invoice.id);
      return { ok: false, code: 'DECLINED', message: stripeCardErrorToMessage(error) };
    }
    // Clique duplo / fatura quitada no meio (corrida com o webhook):
    // re-consulta — paga é sucesso idempotente, nunca erro falso.
    const current = await stripe.invoices.retrieve(invoice.id);
    if (current.status === 'paid') {
      const currentSnapshot = snapshotFromStripeInvoice(current);
      if (currentSnapshot) await syncInvoiceRecord(tenantId, currentSnapshot);
      await releaseInvoiceChargeLease(invoice.id);
      return { ok: true };
    }
    await releaseInvoiceChargeLease(invoice.id);
    throw error;
  }
}

/** Fatura aberta → DECLINED com o motivo REAL do último erro de pagamento
 * (API dahlia: a fatura expõe `payments` (InvoicePayment) em vez de
 * payment_intent direto — o motivo fica no last_payment_error do
 * PaymentIntent do pagamento padrão). */
function declinedFromInvoice(invoice: Stripe.Invoice): PayNowResult {
  const defaultPayment = invoice.payments?.data.find((payment) => payment.is_default);
  const intent = defaultPayment?.payment.payment_intent;
  const lastError =
    typeof intent === 'object' && intent !== null ? intent.last_payment_error : null;
  return {
    ok: false,
    code: 'DECLINED',
    message: stripeCardErrorToMessage({
      code: lastError?.code ?? null,
      decline_code: lastError?.decline_code ?? null,
    }),
  };
}

export type SubscriptionCancellationCode =
  'NO_SUBSCRIPTION' | 'NOT_ACTIVE' | 'ALREADY_SCHEDULED' | 'NOT_SCHEDULED';

export type SubscriptionCancellationResult =
  | { ok: true; cancelAtPeriodEnd: boolean }
  | { ok: false; code: SubscriptionCancellationCode; message: string };

/**
 * Agenda (cancel = true) ou desfaz (cancel = false) o cancelamento da
 * assinatura no fim do período. O acesso continua até o fim do período
 * (trial incluso) e nada mais é cobrado — a Stripe envia o
 * `customer.subscription.deleted` só no fim, e o webhook é quem vira o
 * status para CANCELED. O flag vai para o banco NA HORA (sem esperar o
 * webhook, que grava o mesmo valor depois — idempotente por valor).
 */
export async function setSubscriptionCancellationAtPeriodEnd(
  tenantId: string,
  cancel: boolean,
): Promise<SubscriptionCancellationResult> {
  const stripe = getStripe();
  if (!stripe) throw new BillingConfigError();

  const subscription = await prisma.subscription.findUnique({
    where: { tenantId },
    select: { stripeSubscriptionId: true, status: true, cancelAtPeriodEnd: true },
  });
  if (!subscription?.stripeSubscriptionId) {
    return {
      ok: false,
      code: 'NO_SUBSCRIPTION',
      message: 'Nenhuma assinatura para cancelar. Assine um plano primeiro.',
    };
  }
  if (!ACTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status)) {
    return {
      ok: false,
      code: 'NOT_ACTIVE',
      message: 'Esta assinatura não está mais ativa.',
    };
  }
  if (cancel && subscription.cancelAtPeriodEnd) {
    return {
      ok: false,
      code: 'ALREADY_SCHEDULED',
      message: 'Esta assinatura já está agendada para cancelar no fim do período.',
    };
  }
  if (!cancel && !subscription.cancelAtPeriodEnd) {
    return {
      ok: false,
      code: 'NOT_SCHEDULED',
      message: 'Este cancelamento já foi desfeito.',
    };
  }

  try {
    await stripe.subscriptions.update(subscription.stripeSubscriptionId, {
      cancel_at_period_end: cancel,
    });
  } catch (error) {
    if (error instanceof Stripe.errors.StripeInvalidRequestError) {
      // Race com customer.subscription.deleted: a sub já foi encerrada —
      // o webhook já (ou vai) marcar o banco como CANCELED.
      return {
        ok: false,
        code: 'NOT_ACTIVE',
        message: 'Esta assinatura já foi encerrada.',
      };
    }
    throw error;
  }

  // Stripe primeiro, banco depois: se o banco falhar, o webhook
  // (customer.subscription.updated) reconcilia o flag em segundos.
  await prisma.subscription.update({
    where: { tenantId },
    data: { cancelAtPeriodEnd: cancel },
  });
  return { ok: true, cancelAtPeriodEnd: cancel };
}
