'use client';

import { useEffect } from 'react';

/**
 * Erro global do client (substitui o documento de erro embutido do Next).
 * Erro de render/navegação no navegador NÃO aparece no log do servidor
 * por padrão — reporta para /api/painel/client-error (docker logs) e
 * mostra a mesma UI de "não foi possível carregar" em pt-BR.
 *
 * Documento próprio (sem o layout raiz — o fork exige <html>/<body>):
 * estilos inline mínimos, sem dependências.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    void fetch('/api/painel/client-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: error.message,
        stack: error.stack ?? '',
        digest: error.digest ?? null,
        url: window.location.href,
      }),
      keepalive: true,
    }).catch(() => {
      // Rede morta ou sem sessão: nada a fazer — o console do navegador
      // continua com o erro original para diagnóstico manual.
    });
  }, [error]);

  return (
    <html lang="pt-BR">
      <body
        style={{
          margin: 0,
          background: '#0a0a0a',
          color: '#ededed',
          fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
        }}
      >
        <div
          style={{
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
          }}
        >
          <div style={{ maxWidth: '28rem', textAlign: 'center' }}>
            <h1 style={{ fontSize: '1.25rem', fontWeight: 600, margin: '0 0 0.75rem' }}>
              Esta página não pôde carregar
            </h1>
            <p style={{ fontSize: '0.875rem', color: '#a1a1a1', margin: '0 0 1.5rem' }}>
              Recarregue para tentar novamente, ou volte.
            </p>
            <button
              type="button"
              onClick={reset}
              style={{
                borderRadius: '0.5rem',
                border: '1px solid #3f3f3f',
                background: 'transparent',
                color: '#ededed',
                padding: '0.5rem 1.25rem',
                fontSize: '0.875rem',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              Recarregar
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
