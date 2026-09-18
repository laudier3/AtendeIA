'use client';

/**
 * Estado de erro da área administrativa: falha de banco/servidor em qualquer
 * página /admin mostra um cartão amigável com tentar novamente — sem vazar
 * detalhes internos do erro (mensagem técnica só no log do servidor).
 */
export default function AdminError({ reset }: { reset: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border bg-card/40 px-4 py-16 text-center">
      <p className="text-sm font-medium text-foreground">Não foi possível carregar esta página.</p>
      <p className="max-w-md text-xs text-muted-foreground">
        Ocorreu um erro inesperado. Tente novamente em instantes.
      </p>
      <button
        type="button"
        onClick={reset}
        className="mt-2 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        Tentar novamente
      </button>
    </div>
  );
}
