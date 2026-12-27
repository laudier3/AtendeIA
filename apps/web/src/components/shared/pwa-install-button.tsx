'use client';

import { useEffect, useState } from 'react';
import { Download, Smartphone } from 'lucide-react';

/**
 * Botão "Instalar app" (PWA): aparece só quando o navegador oferece a
 * instalação (evento beforeinstallprompt) e esconde quando o app já está
 * instalado (display-mode standalone) ou o usuário instala na hora.
 * Sem loja de aplicativos: o próprio navegador cria o atalho.
 */

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

function isStandalone(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(display-mode: standalone)').matches;
}

export function PwaInstallButton({ className }: { className?: string }) {
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  // Inicializador lazy (roda no render, não no efeito): app já instalado
  // (display-mode standalone) nunca mostra o botão.
  const [installed, setInstalled] = useState(() => isStandalone());

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPromptEvent(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setPromptEvent(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (installed) return null;
  if (!promptEvent) return null;

  return (
    <button
      type="button"
      onClick={() => {
        promptEvent.prompt().catch(() => undefined);
        setPromptEvent(null);
      }}
      className={
        className ??
        'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-sidebar-foreground/70 outline-none transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground focus-visible:ring-3 focus-visible:ring-ring/50'
      }
    >
      {className ? (
        <Smartphone className="size-4" data-icon="inline-start" aria-hidden="true" />
      ) : (
        <Download className="size-5 shrink-0" aria-hidden="true" />
      )}
      Instalar app
    </button>
  );
}
