'use client';

import { SubscribeButton } from './subscribe-button';

/**
 * Botão "Assinar" da seção de planos (Fase 3, checkout embutido na Fase
 * 10): wrapper fino do botão compartilhado com o modal de planos.
 */
export function SubscribePlanForm({ planCode, planName }: { planCode: string; planName: string }) {
  return <SubscribeButton planCode={planCode} planName={planName} className="w-full" />;
}
