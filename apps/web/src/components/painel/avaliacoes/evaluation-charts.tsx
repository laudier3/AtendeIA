import { Star } from 'lucide-react';

// ─── Gráficos das avaliações (SVG/HTML inline, render no servidor) ──
// Sem lib de charts: os números vêm prontos do servidor e o desenho só os
// posiciona. Paleta sequencial de UM matiz (azul) — a nota é magnitude,
// nunca identidade por cor; o texto usa os tokens de tinta do app. Tema
// escuro selecionado com os mesmos degraus do claro (media query + toggle),
// não um flip automático. Degraus: #d7e6f7 → #a8c8ee → #6fa5e3 → #3987e5
// → #2a78d6 (claro); escuro sobe os passos para a superfície escura.

const RATING_LABELS: Record<number, string> = {
  1: '1 — péssimo',
  2: '2 — ruim',
  3: '3 — regular',
  4: '4 — bom',
  5: '5 — excelente',
};

/** Distribuição 1–5: barras horizontais com valor na ponta (rótulo
 * seletivo: dentro quando cabe, fora quando não). */
export function DistributionChart({
  distribution,
  total,
}: {
  distribution: Record<1 | 2 | 3 | 4 | 5, number>;
  total: number;
}) {
  const max = Math.max(1, ...Object.values(distribution));
  const rows = ([5, 4, 3, 2, 1] as const).map((rating, index) => ({
    rating,
    count: distribution[rating],
    percent: total > 0 ? Math.round((distribution[rating] / total) * 100) : 0,
    step: 4 - index, // 0..4 → degrau da rampa
  }));

  return (
    <figure className="viz-root">
      <style>{`
        .viz-root {
          --chart-0: #d7e6f7;
          --chart-1: #a8c8ee;
          --chart-2: #6fa5e3;
          --chart-3: #3987e5;
          --chart-4: #2a78d6;
        }
        @media (prefers-color-scheme: dark) {
          :root:where(:not([data-theme="light"])) .viz-root {
            --chart-0: #2b3f5c;
            --chart-1: #3a5a80;
            --chart-2: #4d76a8;
            --chart-3: #6f9fe0;
            --chart-4: #3987e5;
          }
        }
        :root[data-theme="dark"] .viz-root {
          --chart-0: #2b3f5c;
          --chart-1: #3a5a80;
          --chart-2: #4d76a8;
          --chart-3: #6f9fe0;
          --chart-4: #3987e5;
        }
      `}</style>
      <figcaption className="mb-3 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold tracking-tight">Distribuição das notas</span>
        <span className="text-xs text-muted-foreground">
          {total > 0 ? `${total} avaliação(ões)` : 'sem avaliações ainda'}
        </span>
      </figcaption>
      <div
        role="img"
        aria-label={`Distribuição das notas: ${rows.map((row) => `${RATING_LABELS[row.rating]}: ${row.count}`).join(', ')}`}
        className="space-y-2"
      >
        {rows.map((row) => {
          const width = total > 0 ? Math.max((row.count / max) * 100, row.count > 0 ? 6 : 0) : 0;
          return (
            <div key={row.rating} className="flex items-center gap-2">
              <span className="w-24 shrink-0 truncate text-xs text-muted-foreground">
                {RATING_LABELS[row.rating]}
              </span>
              <div className="h-5 flex-1 rounded-lg bg-muted/40">
                <div
                  className="flex h-full items-center rounded-lg pl-2"
                  style={{
                    width: `${width}%`,
                    minWidth: row.count > 0 ? '1.5rem' : undefined,
                    background: `var(--chart-${row.step})`,
                  }}
                  title={`${row.count} avaliação(ões) — ${row.percent}%`}
                >
                  {row.count > 0 && width > 18 ? (
                    <span className="text-[11px] font-semibold text-slate-900">{row.count}</span>
                  ) : null}
                </div>
              </div>
              {row.count > 0 && width <= 18 ? (
                <span className="w-10 shrink-0 text-xs font-medium text-foreground">
                  {row.count}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </figure>
  );
}

/** Evolução diária: linha única (total por dia) com marcador no máximo e
 * tooltip nativo por ponto. Um eixo só — nunca eixo duplo. */
export function EvolutionChart({
  evolution,
}: {
  evolution: { date: string; total: number; average: number }[];
}) {
  const width = 640;
  const height = 180;
  const padLeft = 36;
  const padRight = 12;
  const padTop = 14;
  const padBottom = 26;
  const innerWidth = width - padLeft - padRight;
  const innerHeight = height - padTop - padBottom;

  const points = evolution;
  const maxTotal = Math.max(1, ...points.map((point) => point.total));
  const yTicks = 4;
  const niceMax = Math.ceil(maxTotal / yTicks) * yTicks;

  const x = (index: number): number =>
    padLeft + (points.length <= 1 ? innerWidth / 2 : (index / (points.length - 1)) * innerWidth);
  const y = (total: number): number => padTop + innerHeight - (total / niceMax) * innerHeight;

  const path = points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${x(index)},${y(point.total)}`)
    .join(' ');
  const maxIndex = points.reduce(
    (best, point, index) => (point.total > (points[best]?.total ?? 0) ? index : best),
    0,
  );

  // Rótulos do eixo X: primeiro, meio e último (evita colisão em 30 dias).
  const labelIndexes = new Set<number>(
    points.length <= 8
      ? points.map((_, index) => index)
      : [0, Math.floor((points.length - 1) / 2), points.length - 1],
  );

  return (
    <figure className="viz-root">
      <style>{`
        .viz-root { --chart-line: #2a78d6; }
        @media (prefers-color-scheme: dark) {
          :root:where(:not([data-theme="light"])) .viz-root { --chart-line: #3987e5; }
        }
        :root[data-theme="dark"] .viz-root { --chart-line: #3987e5; }
      `}</style>
      <figcaption className="mb-3 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold tracking-tight">Evolução no período</span>
        <span className="text-xs text-muted-foreground">avaliações por dia</span>
      </figcaption>
      {points.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
          Sem avaliações no período.
        </p>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full"
          role="img"
          aria-label="Evolução diária das avaliações"
        >
          {/* Grade: hairline 1px, um degrau fora da superfície. */}
          {Array.from({ length: yTicks + 1 }, (_, index) => {
            const value = niceMax - (index / yTicks) * niceMax;
            const tickY = padTop + (index / yTicks) * innerHeight;
            return (
              <g key={index}>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={tickY}
                  y2={tickY}
                  stroke="var(--border)"
                  strokeWidth={1}
                />
                <text
                  x={padLeft - 6}
                  y={tickY + 3}
                  textAnchor="end"
                  fill="var(--muted-foreground)"
                  fontSize={10}
                >
                  {value}
                </text>
              </g>
            );
          })}
          {points.map((point, index) => (
            <text
              key={point.date}
              x={x(index)}
              y={height - 8}
              textAnchor="middle"
              fill="var(--muted-foreground)"
              fontSize={10}
            >
              {labelIndexes.has(index) ? point.date.slice(5) : ''}
            </text>
          ))}

          {/* Série: linha 2px, cantos arredondados. */}
          <path
            d={path}
            fill="none"
            stroke="var(--chart-line)"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Máximo: marcador ≥ 8px com anel de superfície de 2px. */}
          {points[maxIndex] && points[maxIndex].total > 0 ? (
            <>
              <circle
                cx={x(maxIndex)}
                cy={y(points[maxIndex].total)}
                r={4.5}
                fill="var(--chart-line)"
                stroke="var(--card)"
                strokeWidth={2}
              />
              <text
                x={x(maxIndex)}
                y={y(points[maxIndex].total) - 10}
                textAnchor="middle"
                fill="var(--foreground)"
                fontSize={10}
                fontWeight={600}
              >
                {points[maxIndex].total}
              </text>
            </>
          ) : null}

          {/* Camada de hover: alvos invisíveis ≥ 8px com tooltip nativo. */}
          {points.map((point, index) => (
            <circle
              key={`hit-${point.date}`}
              cx={x(index)}
              cy={y(point.total)}
              r={8}
              fill="transparent"
            >
              <title>{`${point.date}: ${point.total} avaliação(ões) — média ${point.average.toFixed(1)}`}</title>
            </circle>
          ))}
        </svg>
      )}
    </figure>
  );
}

/** Estrelas 1–5 (preenchidas até a nota) — leitura estática das listas. */
export function RatingStars({ rating, className = '' }: { rating: number; className?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-0.5 ${className}`}
      aria-label={`Nota ${rating} de 5`}
    >
      {[1, 2, 3, 4, 5].map((star) => (
        <Star
          key={star}
          className={`size-3.5 ${star <= rating ? 'fill-amber-400 text-amber-400' : 'text-border'}`}
          aria-hidden="true"
        />
      ))}
    </span>
  );
}
