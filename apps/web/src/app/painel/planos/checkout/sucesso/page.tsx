import type { Metadata } from 'next';
import Link from 'next/link';
import { prisma } from '@smartatende/database';
import { buttonVariants } from '@smartatende/ui';
import { CheckCircle2, CreditCard, MessageCircle, XCircle } from 'lucide-react';

import { SuccessRedirect } from '@/components/painel/success-redirect';
import { VerifyPaymentStatus } from '@/components/painel/verify-payment-status';
import { requireTenantSession } from '@/lib/analytics';
import { applyCheckoutSessionState, getStripe } from '@/lib/billing/stripe';

export const metadata: Metadata = { title: 'Confirmação de pagamento' };

type SearchParams = Promise<{ plano?: string | string[]; session_id?: string | string[] }>;

/**
 * Tela pós-checkout (Fase 10, endurecida na Fase 11): chega via onComplete
 * do checkout embutido ou pelo return_url da Stripe (que agora carrega o
 * session_id). NADA aqui é renderizado sem verificação no SERVIDOR —
 * nunca fingir sucesso (spec §40):
 *
 * 1. Prova forte: ?session_id → retrieve da sessão na Stripe, exigindo que
 *    ela pertença ao tenant (client_reference_id), esteja `complete` e com
 *    payment_status `paid` (cobrança imediata) ou `no_payment_required`
 *    (trial de 7 dias — nada cobrado agora, a 1ª mensalidade vem no fim
 *    do teste). Qualquer outro status não é prova de nada. A prova forte
 *    também SINCRONIZA o estado da assinatura no banco (recompra religa
 *    acesso + conexões WhatsApp pausadas mesmo com o webhook fora do ar).
 * 2. Fallback do banco: assinatura do tenant já virada para ACTIVE/TRIALING
 *    pelo webhook (race do webhook vs. redirect do cliente).
 *
 * Sem nenhuma das duas provas a tela mostra "Pagamento não confirmado" —
 * com "Verificar novamente" (poll do status) e "Tentar novamente" — e NÃO
 * redireciona para o WhatsApp.
 */
export default async function CheckoutSuccessPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const user = await requireTenantSession();
  const params = await searchParams;
  const rawPlan = Array.isArray(params.plano) ? params.plano[0] : params.plano;
  const planCode = (rawPlan ?? '').trim().slice(0, 40);
  const rawSessionId = Array.isArray(params.session_id) ? params.session_id[0] : params.session_id;
  const sessionId = (rawSessionId ?? '').trim().slice(0, 200);

  // Prova forte: a sessão do checkout existe, é DO tenant e concluiu —
  // paga (paid) ou em trial (no_payment_required, a 1ª cobrança vem no
  // fim dos 7 dias). Qualquer falha aqui NÃO derruba a tela: cai no
  // fallback do banco.
  let sessionProof: 'paid' | 'trial' | null = null; // null = sem prova
  let provenSession: Parameters<typeof applyCheckoutSessionState>[0] | null = null;
  if (sessionId) {
    const stripe = getStripe();
    if (stripe) {
      try {
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        if (session.client_reference_id === user.tenant.id && session.status === 'complete') {
          if (session.payment_status === 'paid') sessionProof = 'paid';
          else if (session.payment_status === 'no_payment_required') sessionProof = 'trial';
          if (sessionProof !== null) provenSession = session;
        }
      } catch {
        sessionProof = null;
      }
    }
  }

  // Webhook fora do ar? A prova forte da sessão também SINCRONIZA o
  // estado: recompra com a linha CANCELED (ou sem vínculo com esta
  // subscription) libera o acesso E religa as conexões WhatsApp pausadas
  // na hora — o webhook só reaplica por cima quando voltar.
  if (provenSession && typeof provenSession.subscription === 'string') {
    const row = await prisma.subscription.findUnique({
      where: { tenantId: user.tenant.id },
      select: { stripeSubscriptionId: true, status: true },
    });
    const needsSync =
      !row || row.stripeSubscriptionId !== provenSession.subscription || row.status === 'CANCELED';
    if (needsSync) {
      try {
        await applyCheckoutSessionState(provenSession);
      } catch (error) {
        // Fail-open: o webhook/auto-cura reconciliam quando voltarem a
        // chegar — a tela NUNCA deve derrubar por causa da sincronização.
        console.error(
          '[billing] falha ao sincronizar sessão do checkout na tela de sucesso:',
          error,
        );
      }
    }
  }

  // Fallback: o webhook já confirmou a assinatura deste tenant no banco.
  const subscription = await prisma.subscription.findUnique({
    where: { tenantId: user.tenant.id },
    select: {
      status: true,
      stripeCustomerId: true,
      plan: { select: { code: true, name: true } },
    },
  });
  const dbOk =
    (subscription?.status === 'ACTIVE' || subscription?.status === 'TRIALING') &&
    (!planCode || subscription.plan.code === planCode);

  const verified = sessionProof !== null || dbOk;
  const paid = sessionProof !== null ? sessionProof === 'paid' : subscription?.status === 'ACTIVE';

  const plan = planCode ? await prisma.plan.findUnique({ where: { code: planCode } }) : null;
  const planName = subscription?.plan.name ?? plan?.name ?? null;

  // Cartão salvo (best-effort): a Stripe guarda o cartão do cliente para
  // as cobranças automáticas da assinatura; aqui só exibimos a bandeira e
  // os 4 últimos dígitos — e apenas no ramo de SUCESSO (a tela de falha
  // não consulta a Stripe).
  let cardLabel: string | null = null;
  if (verified) {
    try {
      // stripeCustomerId fica na linha Subscription (guardada ANTES do
      // checkout — ver lib/billing/stripe.ts); o cartão é listado da Stripe.
      const stripe = getStripe();
      if (subscription?.stripeCustomerId && stripe) {
        const methods = await stripe.paymentMethods.list({
          customer: subscription.stripeCustomerId,
          type: 'card',
          limit: 1,
        });
        const card = methods.data[0]?.card;
        if (card?.brand && card.last4) cardLabel = `${card.brand} •••• ${card.last4}`;
      }
    } catch {
      cardLabel = null;
    }
  }

  if (!verified) {
    return (
      <div className="mx-auto w-full max-w-xl py-10 text-center sm:py-16">
        <XCircle className="mx-auto size-14 text-destructive" aria-hidden="true" />
        <h1 className="mt-4 text-2xl font-bold tracking-tight">Pagamento não confirmado</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Não encontramos um pagamento confirmado para esta assinatura. Se você acabou de pagar,
          aguarde alguns instantes e verifique novamente.
        </p>

        <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <VerifyPaymentStatus />
          {planCode && (
            <Link
              href={`/painel/planos/checkout?plano=${encodeURIComponent(planCode)}`}
              className={buttonVariants({ size: 'lg' })}
            >
              Tentar novamente
            </Link>
          )}
          <Link href="/painel" className={buttonVariants({ variant: 'outline', size: 'lg' })}>
            Ir para o painel
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-xl py-10 text-center sm:py-16">
      <CheckCircle2 className="mx-auto size-14 text-primary" aria-hidden="true" />
      <h1 className="mt-4 text-2xl font-bold tracking-tight">
        {paid ? 'Pagamento realizado!' : 'Teste grátis iniciado!'}
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {paid ? (
          <>
            Obrigado pela compra{planName ? ` do plano ${planName}` : ''}. Em instantes seu acesso é
            liberado automaticamente.
          </>
        ) : (
          <>
            Seu teste grátis de 7 dias começou{planName ? ` no plano ${planName}` : ''}. O cartão
            será cobrado automaticamente após o período de teste.
          </>
        )}
      </p>

      <div className="mt-6 rounded-xl border border-border/60 bg-card/40 p-4 text-left">
        <p className="flex items-center gap-2 text-sm">
          <CreditCard className="size-4 shrink-0 text-primary" aria-hidden="true" />
          {cardLabel ? (
            <span>
              Seu cartão <strong className="font-semibold">{cardLabel}</strong> ficou salvo com
              segurança e será usado nas cobranças automáticas do plano.
            </span>
          ) : (
            <span>
              Seu cartão ficou salvo com segurança na Stripe e será usado nas cobranças automáticas
              do plano.
            </span>
          )}
        </p>
      </div>

      <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
        <Link href="/painel/integracoes" className={buttonVariants({ size: 'lg' })}>
          <MessageCircle data-icon="inline-start" className="size-4" aria-hidden="true" />
          Integrar WhatsApp agora
        </Link>
        <Link href="/painel" className={buttonVariants({ variant: 'outline', size: 'lg' })}>
          Ir para o painel
        </Link>
      </div>

      <SuccessRedirect target="/painel/integracoes" seconds={6} />
    </div>
  );
}
