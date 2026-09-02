/**
 * Skeleton do painel exibido durante o carregamento das páginas
 * (troca de rota). Reflete o esqueleto da Visão geral.
 */
export default function PainelLoading() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Carregando painel">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((index) => (
          <div
            key={index}
            className="h-32 animate-pulse rounded-2xl border border-border bg-card/60"
          />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="h-80 animate-pulse rounded-2xl border border-border bg-card/60 lg:col-span-2" />
        <div className="h-80 animate-pulse rounded-2xl border border-border bg-card/60" />
      </div>
      <div className="h-72 animate-pulse rounded-2xl border border-border bg-card/60" />
    </div>
  );
}
