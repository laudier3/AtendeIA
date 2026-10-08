import type Stripe from 'stripe';

/**
 * Camada de dados da seção Financeiro (/admin/financeiro) — MÓDULO PURO:
 * recebe o cliente Stripe por parâmetro (injeção de dependência) para ser
 * unit-testável sem server-only nem banco. A página RSC obtém o cliente
 * via getStripe() (o MESMO singleton da integração existente — nenhuma
 * configuração ou credencial nova) e enriquece os pagamentos com o mapa
 * customerId → subscriptionId do NOSSO banco (Subscription), porque a
 * API versão dahlia removeu `charge.invoice` — a ligação cobrança→fatura
 * hoje só existe via PaymentRecord (busca N+1; exibimos "—" honesto).
 *
 * Somente LEITURA (spec §10): a conta é standard (não Connect) e a API
 * não suporta criar payouts nesse contexto — a aba Saques é display-only.
 * Sem mutação → sem AuditLog (leituras não são ações administrativas).
 *
 * Filas e busca são EM MEMÓRIA sobre as 100 mais recentes de cada
 * recurso (SaaS pequeno; escalar com auto-paginação server-side quando o
 * volume justificar).
 */

// ─── Helpers ──────────────────────────────────────────────────────────────

function epochToDate(epoch: number | null | undefined): Date | null {
  return epoch ? new Date(epoch * 1000) : null;
}

/** Moedas reconhecidas para exibição (o produto é BRL; demais códigos
 * caem para BRL — ICU moderno NÃO lança para código desconhecido, então
 * fallback por try/catch seria código morto). */
const DISPLAY_CURRENCIES = new Set(['BRL', 'USD', 'EUR']);

/** Valor em centavos → moeda da Stripe (fallback BRL se código inválido). */
export function formatStripeAmount(
  cents: number | null | undefined,
  currency: string | null | undefined,
): string {
  const raw = (currency ?? 'brl').toUpperCase();
  const code = DISPLAY_CURRENCIES.has(raw) ? raw : 'BRL';
  return ((cents ?? 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: code });
}

function normalizeQ(q: string | undefined): string {
  return (q ?? '').trim().toLowerCase();
}

/** Identidade do customer expandido (ou não): DeletedCustomer não tem
 * name/e-mail — vira "Cliente removido". */
function customerIdentity(
  customer: Stripe.Customer | Stripe.DeletedCustomer | string | null | undefined,
): { id: string | null; name: string | null; email: string | null } {
  if (typeof customer === 'string') return { id: customer, name: null, email: null };
  if (!customer) return { id: null, name: null, email: null };
  if (customer.deleted) return { id: customer.id, name: null, email: null };
  return { id: customer.id, name: customer.name ?? null, email: customer.email ?? null };
}

function paginate<T>(rows: T[], page: number, pageSize: number): { total: number; rows: T[] } {
  const start = (page - 1) * pageSize;
  return { total: rows.length, rows: rows.slice(start, start + pageSize) };
}

// ─── Status amigáveis ─────────────────────────────────────────────────────

/** Status Stripe → rótulo pt-BR (spec §2: filtros e badges). */
export const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = {
  active: 'Ativa',
  trialing: 'Teste',
  past_due: 'Atrasada',
  unpaid: 'Inadimplente',
  incomplete: 'Incompleta',
  incomplete_expired: 'Expirada',
  paused: 'Pausada',
  canceled: 'Cancelada',
};

/** Cobranças: dahlia não tem status "refunded" — estorno é `refunded: true`. */
export const CHARGE_STATUS_LABELS: Record<string, string> = {
  succeeded: 'Paga',
  pending: 'Pendente',
  failed: 'Falhou',
};

/** Saques — mapeamento EXATO da spec §4. */
export const PAYOUT_STATUS_LABELS: Record<string, string> = {
  pending: 'Pendente',
  in_transit: 'Em trânsito',
  paid: 'Pago',
  failed: 'Falhou',
  canceled: 'Cancelado',
};

export const PAYOUT_STATUS_VARIANTS: Record<
  string,
  'default' | 'outline' | 'secondary' | 'destructive'
> = {
  paid: 'default',
  in_transit: 'secondary',
  pending: 'outline',
  failed: 'destructive',
  canceled: 'outline',
};

/** interval do preço recorrente → rótulo (filtro de periodicidade). */
export const INTERVAL_LABELS: Record<string, string> = {
  day: 'Diária',
  week: 'Semanal',
  month: 'Mensal',
  year: 'Anual',
};

/** Intervalo do payout automático da conta → rótulo ("—" quando ausente). */
function payoutScheduleLabel(
  schedule: { interval?: string | null } | null | undefined,
): string | null {
  if (!schedule?.interval) return null;
  const labels: Record<string, string> = {
    daily: 'Diário',
    weekly: 'Semanal',
    monthly: 'Mensal',
    quarterly: 'Trimestral',
    manual: 'Manual',
  };
  return labels[schedule.interval] ?? schedule.interval;
}

// ─── Resumo ───────────────────────────────────────────────────────────────

export type StripeFinancialOverview = {
  availableCents: number;
  pendingCents: number;
  totalCents: number;
  currency: string;
  /** Intervalo de payout automático da conta (null = conta não expõe). */
  nextPayoutLabel: string | null;
  lastPayout: {
    id: string;
    amountCents: number;
    currency: string;
    status: string;
    statusLabel: string;
    arrivalDate: Date | null;
  } | null;
};

/**
 * Cards do topo: saldo disponível/pendente, moeda, próximo payout
 * (intervalo do schedule da conta — conta standard não expõe data) e
 * último payout com status amigável. 3 chamadas em paralelo.
 */
export async function getStripeFinancialOverview(stripe: Stripe): Promise<StripeFinancialOverview> {
  const [balance, payouts, account] = await Promise.all([
    stripe.balance.retrieve(),
    stripe.payouts.list({ limit: 1 }),
    // null = a própria conta (assinatura da API dahlia exige o argumento).
    stripe.accounts.retrieve(null),
  ]);

  const availableCents = balance.available.reduce((sum, entry) => sum + entry.amount, 0);
  const pendingCents = balance.pending.reduce((sum, entry) => sum + entry.amount, 0);
  const currency =
    balance.available[0]?.currency ??
    balance.pending[0]?.currency ??
    account.default_currency ??
    'brl';

  const last = payouts.data[0];
  return {
    availableCents,
    pendingCents,
    totalCents: availableCents + pendingCents,
    currency,
    nextPayoutLabel: payoutScheduleLabel(account.settings?.payouts?.schedule),
    lastPayout: last
      ? {
          id: last.id,
          amountCents: last.amount,
          currency: last.currency,
          status: last.status,
          statusLabel: PAYOUT_STATUS_LABELS[last.status] ?? last.status,
          arrivalDate: epochToDate(last.arrival_date),
        }
      : null,
  };
}

// ─── Assinaturas ──────────────────────────────────────────────────────────

export type StripeSubscriptionRow = {
  id: string;
  customerId: string;
  customerName: string | null;
  customerEmail: string | null;
  productName: string | null;
  planCode: string | null;
  priceCents: number | null;
  currency: string;
  interval: string | null;
  intervalLabel: string | null;
  status: string;
  statusLabel: string;
  createdDate: Date | null;
  /** Fim do período corrente = próxima cobrança (dahlia: vive no item). */
  nextChargeDate: Date | null;
  cancelAtPeriodEnd: boolean;
};

export type StripeSubscriptionsResult = {
  total: number;
  rows: StripeSubscriptionRow[];
  /** Códigos de plano presentes no conjunto (abas do filtro por plano). */
  planCodes: string[];
  /** Periodicidades presentes no conjunto (abas do filtro por período). */
  periods: string[];
};

/**
 * Assinaturas Stripe (100 mais recentes): plano via `metadata.planCode` do
 * price do primeiro item, próximo cobrança via `items.data[0].current_period_end`
 * (dahlia removeu o campo do topo da subscription). Filtros e paginação em
 * memória; `planCodes`/`periods` derivam do conjunto inteiro para as abas.
 */
export async function listStripeSubscriptions(
  stripe: Stripe,
  input: {
    page: number;
    pageSize: number;
    q?: string | undefined;
    status?: string | undefined;
    plan?: string | undefined;
    period?: string | undefined;
  },
): Promise<StripeSubscriptionsResult> {
  const [subscriptions, products] = await Promise.all([
    stripe.subscriptions.list({ limit: 100, expand: ['data.customer', 'data.items.data.price'] }),
    stripe.products.list({ limit: 100 }),
  ]);
  const productNames = new Map(products.data.map((product) => [product.id, product.name]));

  const all: StripeSubscriptionRow[] = subscriptions.data.map((sub) => {
    const item = sub.items?.data[0];
    const price = item?.price;
    const productId =
      typeof price?.product === 'string' ? price.product : (price?.product?.id ?? null);
    const interval = price?.recurring?.interval ?? null;
    const identity = customerIdentity(sub.customer);
    return {
      id: sub.id,
      customerId: identity.id ?? '—',
      customerName: identity.name,
      customerEmail: identity.email,
      productName: productId ? (productNames.get(productId) ?? null) : null,
      planCode: price?.metadata?.planCode ?? null,
      priceCents: price?.unit_amount ?? null,
      currency: price?.currency ?? 'brl',
      interval,
      intervalLabel: interval ? (INTERVAL_LABELS[interval] ?? interval) : null,
      status: sub.status,
      statusLabel: SUBSCRIPTION_STATUS_LABELS[sub.status] ?? sub.status,
      createdDate: epochToDate(sub.created),
      nextChargeDate: epochToDate(item?.current_period_end),
      cancelAtPeriodEnd: sub.cancel_at_period_end,
    };
  });

  const q = normalizeQ(input.q);
  const filtered = all.filter((row) => {
    if (input.status && row.status !== input.status) return false;
    if (input.plan && row.planCode !== input.plan) return false;
    if (input.period && row.interval !== input.period) return false;
    if (q) {
      const haystack = [row.id, row.customerId, row.customerName, row.customerEmail, row.planCode]
        .filter((value): value is string => Boolean(value))
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  return {
    ...paginate(filtered, input.page, input.pageSize),
    planCodes: [...new Set(all.map((row) => row.planCode).filter((v): v is string => Boolean(v)))],
    periods: [...new Set(all.map((row) => row.interval).filter((v): v is string => Boolean(v)))],
  };
}

// ─── Pagamentos ───────────────────────────────────────────────────────────

export type StripePaymentRow = {
  id: string;
  customerId: string | null;
  customerName: string | null;
  customerEmail: string | null;
  amountCents: number;
  currency: string;
  status: string;
  statusLabel: string;
  /** type de payment_method_details (card, pix, boleto…). */
  method: string | null;
  methodLabel: string | null;
  createdDate: Date | null;
  /** Enriquecido do NOSSO banco via stripeCustomerId (zero chamadas extra). */
  subscriptionId: string | null;
  /** dahlia removeu charge.invoice — exibimos "—" em vez de busca N+1. */
  invoiceId: null;
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  card: 'Cartão',
  pix: 'Pix',
  boleto: 'Boleto',
  link: 'Link',
  paypal: 'PayPal',
};

/**
 * Cobranças recentes (100): cliente expandido para nome/e-mail e a
 * assinatura vem do mapa local (a fatura não existe mais no objeto
 * charge na API dahlia — ver doc do módulo). Filtro de status inclui
 * "refunded" (charge.refunded === true) — dahlia não tem esse status.
 */
export async function listStripePayments(
  stripe: Stripe,
  input: {
    page: number;
    pageSize: number;
    q?: string | undefined;
    status?: string | undefined;
  },
  subscriptionByCustomer: ReadonlyMap<string, string> | null = null,
): Promise<{ total: number; rows: StripePaymentRow[] }> {
  const charges = await stripe.charges.list({ limit: 100, expand: ['data.customer'] });

  const all: StripePaymentRow[] = charges.data.map((charge) => {
    const identity = customerIdentity(charge.customer);
    const method = charge.payment_method_details?.type ?? null;
    return {
      id: charge.id,
      customerId: identity.id,
      customerName: identity.name,
      customerEmail: identity.email,
      amountCents: charge.amount,
      currency: charge.currency,
      status: charge.refunded ? 'refunded' : charge.status,
      statusLabel: charge.refunded
        ? 'Estornada'
        : (CHARGE_STATUS_LABELS[charge.status] ?? charge.status),
      method,
      methodLabel: method ? (PAYMENT_METHOD_LABELS[method] ?? method) : null,
      createdDate: epochToDate(charge.created),
      subscriptionId: identity.id ? (subscriptionByCustomer?.get(identity.id) ?? null) : null,
      invoiceId: null,
    };
  });

  const q = normalizeQ(input.q);
  const filtered = all.filter((row) => {
    if (input.status && row.status !== input.status) return false;
    if (q) {
      const haystack = [row.id, row.customerId, row.customerName, row.customerEmail]
        .filter((value): value is string => Boolean(value))
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  return paginate(filtered, input.page, input.pageSize);
}

// ─── Saques ───────────────────────────────────────────────────────────────

export type StripePayoutRow = {
  id: string;
  amountCents: number;
  currency: string;
  status: string;
  statusLabel: string;
  statusVariant: 'default' | 'outline' | 'secondary' | 'destructive';
  createdDate: Date | null;
  /** Chegada prevista dos fundos (o objeto não expõe data efetiva). */
  arrivalDate: Date | null;
  /** Destino NÃO-sensível (method: standard/instant; type: bank_account). */
  method: string | null;
  type: string | null;
};

/** Saques automáticos da Stripe (display-only — ver doc do módulo). */
export async function listStripePayouts(
  stripe: Stripe,
  input: {
    page: number;
    pageSize: number;
    q?: string | undefined;
    status?: string | undefined;
  },
): Promise<{ total: number; rows: StripePayoutRow[] }> {
  const payouts = await stripe.payouts.list({ limit: 100 });

  const all: StripePayoutRow[] = payouts.data.map((payout) => ({
    id: payout.id,
    amountCents: payout.amount,
    currency: payout.currency,
    status: payout.status,
    statusLabel: PAYOUT_STATUS_LABELS[payout.status] ?? payout.status,
    statusVariant: PAYOUT_STATUS_VARIANTS[payout.status] ?? 'outline',
    createdDate: epochToDate(payout.created),
    arrivalDate: epochToDate(payout.arrival_date),
    method: payout.method ?? null,
    type: payout.type ?? null,
  }));

  const q = normalizeQ(input.q);
  const filtered = all.filter((row) => {
    if (input.status && row.status !== input.status) return false;
    if (q) {
      const haystack = [row.id, row.statusLabel, row.method, row.type]
        .filter((value): value is string => Boolean(value))
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  return paginate(filtered, input.page, input.pageSize);
}
