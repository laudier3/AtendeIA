'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Cookie, X } from 'lucide-react';

const STORAGE_KEY = 'smartatende-consent';
const COOKIE_NAME = 'smartatende_consent';
const DISMISSED_KEY = 'smartatende-consent-dismissed';

type Consent = 'all' | 'essential';

// localStorage não emite eventos de mudança — o subscribe é noop e estável;
// o snapshot só é lido uma vez (na hidratação) e não muda durante a sessão.
const emptySubscribe = () => () => {};

function getStoredConsent(): Consent | null {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === 'all' || stored === 'essential' ? stored : null;
  } catch {
    return null;
  }
}

/** Snapshot do client: mostra o modal quando ainda não há escolha nem dispensa. */
function getShouldShowConsent(): boolean {
  try {
    if (window.sessionStorage.getItem(DISMISSED_KEY) === '1') return false;
  } catch {
    // sessionStorage indisponível — vale o que o localStorage disser
  }
  return getStoredConsent() === null;
}

/**
 * Modal de consentimento (LGPD): cookies + aceite dos Termos de uso e da
 * Política de privacidade. Exibido na primeira visita até o visitante
 * escolher; "Somente necessários" mantém apenas os cookies essenciais
 * (sessão, atribuição de indicação e o próprio registro do consentimento).
 * O estado vem de useSyncExternalStore (localStorage) para nunca renderizar
 * no servidor e não causar hydration mismatch.
 */
export function CookieConsent() {
  // Decisão de exibir: lida do localStorage/sessionStorage via snapshot
  // (nunca renderiza no servidor); `dismissed` apenas esconde o modal após
  // a interação do visitante na sessão atual.
  const shouldShow = useSyncExternalStore(emptySubscribe, getShouldShowConsent, () => false);
  const [dismissed, setDismissed] = useState(false);
  const visible = shouldShow && !dismissed;
  const acceptRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!visible) return;
    acceptRef.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      dismiss();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible]);

  function choose(choice: Consent) {
    try {
      window.localStorage.setItem(STORAGE_KEY, choice);
    } catch {
      // sem localStorage — o cookie abaixo ainda registra a escolha
    }
    // 1 ano; acessível ao servidor para respeitar a escolha antes do JS.
    document.cookie = `${COOKIE_NAME}=${choice}; max-age=31536000; path=/; samesite=lax`;
    setDismissed(true);
  }

  function dismiss() {
    setDismissed(true);
    try {
      window.sessionStorage.setItem(DISMISSED_KEY, '1');
    } catch {
      // sem sessionStorage — o modal reaparece na próxima visita
    }
  }

  if (!visible) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        aria-hidden="true"
        onClick={dismiss}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cookie-consent-title"
        className="relative w-full max-w-md rounded-2xl border border-white/10 bg-card p-6 shadow-2xl"
      >
        <button
          type="button"
          onClick={dismiss}
          aria-label="Fechar sem escolher agora"
          className="absolute right-3 top-3 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <X className="size-4" aria-hidden="true" />
        </button>

        <span className="flex size-12 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-md shadow-primary/30">
          <Cookie className="size-6" aria-hidden="true" />
        </span>

        <h2 id="cookie-consent-title" className="mt-4 text-lg font-semibold tracking-tight">
          Este site usa cookies
        </h2>

        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Usamos cookies essenciais para o funcionamento da plataforma — sessão, atribuição de
          indicação e o registro da sua escolha — e, com a sua permissão, para melhorar a sua
          experiência. Ao aceitar, você concorda com os nossos{' '}
          <Link
            href="/termos"
            className="font-medium text-foreground underline decoration-primary/60 underline-offset-2 hover:text-primary"
          >
            Termos de uso
          </Link>{' '}
          e com a{' '}
          <Link
            href="/privacidade"
            className="font-medium text-foreground underline decoration-primary/60 underline-offset-2 hover:text-primary"
          >
            Política de privacidade
          </Link>
          .
        </p>

        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row">
          <button
            type="button"
            onClick={() => choose('essential')}
            className="inline-flex flex-1 items-center justify-center rounded-lg border border-white/10 bg-white/5 px-4 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Somente necessários
          </button>
          <button
            ref={acceptRef}
            type="button"
            onClick={() => choose('all')}
            className="inline-flex flex-1 items-center justify-center rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-md shadow-primary/30 transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Aceitar todos
          </button>
        </div>

        <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
          Você pode mudar essa escolha a qualquer momento, apagando os dados de navegação deste site
          no seu navegador.
        </p>
      </div>
    </div>
  );
}
