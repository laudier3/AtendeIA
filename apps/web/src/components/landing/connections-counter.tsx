'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { cn } from '@smartatende/ui';

import { connectionLabel } from '@/lib/connection-label';
import { getReducedMotion, subscribeReducedMotion } from '@/lib/reduced-motion';

const ANIMATION_MS = 1200;

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Contador de conexões da landing — o número REAL de conexões WhatsApp
 * ativas (Meta + Evolution) vem do servidor via prop; nunca inventamos
 * valor. A animação só interpola a EXIBIÇÃO do número (ease-out curto,
 * tabular-nums = largura estável, sem saltos de layout); com
 * `prefers-reduced-motion` o valor final aparece direto.
 */
export function ConnectionsCounter({ value, className }: { value: number; className?: string }) {
  // Começa em 0 (igual ao SSR) — o efeito anima até o valor real.
  const [display, setDisplay] = useState(0);
  const rafRef = useRef<number | null>(null);
  const fromRef = useRef(0);
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, getReducedMotion, () => false);

  useEffect(() => {
    if (reducedMotion) {
      // Sem setState síncrono no efeito (react-hooks/set-state-in-effect):
      // o valor final é DERIVADO no render abaixo.
      fromRef.current = value;
      return;
    }

    const from = fromRef.current;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ANIMATION_MS);
      const current = Math.round(from + (value - from) * easeOutCubic(t));
      setDisplay(current);
      fromRef.current = current;
      if (t < 1) rafRef.current = requestAnimationFrame(tick);
      else rafRef.current = null;
    };
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [value, reducedMotion]);

  // reduced-motion: mostra o valor real direto; caso contrário, o interpolado.
  const shown = reducedMotion ? value : display;

  return (
    <div
      role="status"
      className={cn('flex items-center gap-2 text-sm text-muted-foreground', className)}
    >
      <span className="relative flex size-2" aria-hidden="true">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-60" />
        <span className="relative inline-flex size-2 rounded-full bg-primary" />
      </span>
      <span>
        <span className="font-semibold text-foreground tabular-nums">
          {shown.toLocaleString('pt-BR')}
        </span>{' '}
        {connectionLabel(value)}
      </span>
    </div>
  );
}
