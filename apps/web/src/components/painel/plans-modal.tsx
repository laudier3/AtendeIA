'use client';

import { useRef } from 'react';
import { useRouter } from 'next/navigation';
import { Dialog } from '@base-ui/react/dialog';
import { cn } from '@smartatende/ui';
import { Sparkles } from 'lucide-react';

import { dismissPlansModalAction } from '@/app/actions/billing';
import { formatPrice } from '@/lib/format';
import { PLAN_MODAL_COOKIE, SESSION_TTL_SECONDS } from '@/lib/session-cookie';
import type { PlanSummary } from '@/lib/subscription';
import { LIMIT_LABELS } from './labels';
import { SubscribeButton } from './subscribe-button';

/**
 * Modal de planos exibido a cada login enquanto o tenant não tiver plano
 * assinado (Fase 3). Montado pelo layout do painel (decisão no SERVIDOR);
 * aqui é só a apresentação. Qualquer fechamento (Esc, backdrop, "Agora
 * não") grava o cookie de dismiss e refresca — o modal some até o próximo
 * login. Os planos são REAIS do banco e o assinar redireciona para o
 * checkout real da Stripe (spec §40: nada de botão morto).
 */

function planFeatureList(plan: PlanSummary) {
  return Object.entries(plan.limits)
    .filter(([key]) => LIMIT_LABELS[key] !== undefined)
    .map(([key, value]) => ({ label: LIMIT_LABELS[key], value }));
}

export function PlansModal({
  plans,
  canSubscribe,
  tenantName,
}: {
  plans: PlanSummary[];
  canSubscribe: boolean;
  tenantName: string;
}) {
  const router = useRouter();
  const dismissedRef = useRef(false);

  function handleOpenChange(open: boolean) {
    if (!open && !dismissedRef.current) {
      // Idempotente: o base-ui pode disparar onOpenChange mais de uma vez
      // no mesmo fechamento (fechar + desmontar no refresh).
      dismissedRef.current = true;
      // Cookie no CLIENTE primeiro, síncrono: sob carga a action pode
      // demorar e um reload/navegação logo após o clique chegaria ao
      // servidor sem o cookie — o modal voltaria nesta mesma sessão.
      // Sem httpOnly (impossível via JS); o logout apaga pelo mesmo
      // nome+path, então o dismiss continua morrendo no logout.
      document.cookie = `${PLAN_MODAL_COOKIE}=1; max-age=${SESSION_TTL_SECONDS}; path=/; samesite=lax${
        location.protocol === 'https:' ? '; secure' : ''
      }`;
      // Esc, backdrop ou "Agora não": grava o dismiss httpOnly no servidor
      // e re-renderiza o layout sem o modal.
      void dismissPlansModalAction().then(() => router.refresh());
    }
  }

  return (
    <Dialog.Root defaultOpen onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        {/* max-h + overflow: no mobile os 3 cards empilhados são mais altos
            que a tela — sem isso o rodapé (Agora não) fica inacessível. */}
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[min(92vw,44rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border/70 bg-background p-4 shadow-2xl outline-none sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-xl font-bold tracking-tight">
                Ative um plano para continuar
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-sm text-muted-foreground">
                A {tenantName} ainda não tem um plano assinado. Assine para desbloquear a integração
                com o WhatsApp e a IA de atendimento.
              </Dialog.Description>
            </div>
            <span
              aria-hidden="true"
              className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20"
            >
              <Sparkles className="size-5" />
            </span>
          </div>

          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            {plans.map((plan) => (
              <div
                key={plan.code}
                className="flex flex-col rounded-xl border border-border/60 bg-card/60 p-4"
              >
                <p className="text-sm font-semibold tracking-tight">{plan.name}</p>
                <p className="mt-1 flex items-baseline gap-1">
                  <span className="text-xl font-bold tracking-tight">
                    {formatPrice(plan.priceCents)}
                  </span>
                  <span className="text-xs text-muted-foreground">/mês</span>
                </p>
                <ul className="mt-3 flex-1 space-y-1.5 text-xs text-muted-foreground">
                  {planFeatureList(plan).map(({ label, value }) => (
                    <li key={label} className="flex items-center justify-between gap-3">
                      {label}
                      <strong className="font-semibold text-foreground">
                        {value.toLocaleString('pt-BR')}
                      </strong>
                    </li>
                  ))}
                </ul>
                {canSubscribe ? (
                  <SubscribeButton
                    planCode={plan.code}
                    planName={plan.name}
                    className="mt-4 w-full"
                  />
                ) : (
                  <p className="mt-4 text-xs text-muted-foreground">
                    Peça para o Dono, Admin ou Gerente assinar.
                  </p>
                )}
              </div>
            ))}
          </div>

          <div className="mt-5 flex items-center justify-end gap-3">
            <Dialog.Close
              className={cn(
                'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-sm font-medium whitespace-nowrap transition-all outline-none',
                'hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
              )}
            >
              Agora não
            </Dialog.Close>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
