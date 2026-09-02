'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { MessageCircle } from 'lucide-react';

/**
 * Loading global centrado com o ícone do projeto, exibido a cada
 * carregamento/abertura de página e a cada navegação.
 *
 * O template remonta a cada troca de rota de primeiro nível; o effect no
 * pathname cobre navegações em segmentos mais profundos (rotas futuras
 * do painel). Overlay 100% decorativo: pointer-events-none e fora da
 * árvore de acessibilidade — nunca bloqueia interação nem testes.
 */
const MIN_VISIBLE_MS = 400;

export default function Template({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [visible, setVisible] = useState(true);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Garante o overlay visível e agenda o fade-out após a duração
    // mínima. setState fica DENTRO de callbacks (rAF/timeout) — nunca
    // síncrono no corpo do effect (regra react-hooks/set-state-in-effect).
    const raf = requestAnimationFrame(() => {
      setVisible(true);
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => setVisible(false), MIN_VISIBLE_MS);
    });
    return () => cancelAnimationFrame(raf);
  }, [pathname]);

  useEffect(() => {
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, []);

  return (
    <>
      {children}
      <div
        aria-hidden="true"
        className={`fixed inset-0 z-[999] flex items-center justify-center bg-background transition-opacity duration-300 ${
          visible ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {/* Brilho verde, mesmo tom dos cards de auth */}
        <div className="absolute h-44 w-44 rounded-full bg-primary/15 blur-[90px]" />

        {/* Ícone do projeto pulsando */}
        <span className="relative flex size-14 animate-icon-pulse items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/30 motion-reduce:animate-none">
          <MessageCircle className="size-7" aria-hidden="true" />
        </span>
      </div>
    </>
  );
}
