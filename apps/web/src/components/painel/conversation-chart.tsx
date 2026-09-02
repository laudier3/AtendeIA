'use client';

import { useRef, useState, type PointerEvent } from 'react';

import type { DayBucket } from '@/lib/analytics-core';

const WIDTH = 800;
const HEIGHT = 260;
const PAD = { top: 16, right: 16, bottom: 30, left: 36 } as const;

/**
 * Gráfico de conversas por dia — SVG próprio (sem lib de charts, coerente
 * com o design system): linha + área com gradiente, grade discreta, hover
 * com guia vertical, ponto destacado e tooltip, animação de desenho a cada
 * troca de período (remonta via key) e estado vazio real.
 *
 * Acessível: role="img" com resumo, tabela sr-only com os valores e cores
 * que não são o único meio de leitura (tooltip + tabela).
 */
export function ConversationChart({ data }: { data: DayBucket[] }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const total = data.reduce((sum, bucket) => sum + bucket.count, 0);

  if (total === 0) {
    return (
      <div
        className="flex h-64 flex-col items-center justify-center gap-2 px-4 text-center"
        role="img"
        aria-label="Gráfico sem conversas no período selecionado"
      >
        <p className="text-sm font-medium text-foreground">Sem conversas neste período</p>
        <p className="text-xs text-muted-foreground">
          Quando clientes conversarem com sua IA, o gráfico aparece aqui.
        </p>
      </div>
    );
  }

  const maxCount = Math.max(...data.map((bucket) => bucket.count), 1);
  const yMax = Math.max(4, Math.ceil(maxCount * 1.15));
  const innerW = WIDTH - PAD.left - PAD.right;
  const innerH = HEIGHT - PAD.top - PAD.bottom;
  const xAt = (index: number): number =>
    PAD.left + (data.length === 1 ? innerW / 2 : (index / (data.length - 1)) * innerW);
  const yAt = (count: number): number => PAD.top + innerH - (count / yMax) * innerH;

  const linePath = data
    .map(
      (bucket, index) =>
        `${index === 0 ? 'M' : 'L'} ${xAt(index).toFixed(1)} ${yAt(bucket.count).toFixed(1)}`,
    )
    .join(' ');
  const areaPath = `${linePath} L ${xAt(data.length - 1).toFixed(1)} ${(PAD.top + innerH).toFixed(1)} L ${xAt(0).toFixed(1)} ${(PAD.top + innerH).toFixed(1)} Z`;

  const gridValues = [0, Math.round(yMax / 2), yMax];
  const labelStep =
    data.length <= 7
      ? 1
      : data.length <= 31
        ? Math.ceil(data.length / 7)
        : Math.ceil(data.length / 6);

  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const pointerX = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const ratio = (pointerX - PAD.left) / innerW;
    const index = Math.round(ratio * (data.length - 1));
    setHoverIndex(Math.max(0, Math.min(data.length - 1, index)));
  }

  function onPointerLeave() {
    setHoverIndex(null);
  }

  const hovered = hoverIndex !== null ? data[hoverIndex] : null;

  return (
    <div className="relative">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`Gráfico de conversas por dia: ${total} conversas no período`}
        className="h-auto w-full touch-none select-none"
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
      >
        <defs>
          <linearGradient id="conversation-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-1)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--chart-1)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Grade horizontal discreta */}
        {gridValues.map((value) => (
          <g key={value}>
            <line
              x1={PAD.left}
              x2={WIDTH - PAD.right}
              y1={yAt(value)}
              y2={yAt(value)}
              stroke="var(--border)"
              strokeWidth="1"
            />
            <text
              x={PAD.left - 8}
              y={yAt(value) + 4}
              textAnchor="end"
              fontSize="11"
              fill="var(--muted-foreground)"
            >
              {value}
            </text>
          </g>
        ))}

        {/* Rótulos do eixo X (subamostrados em períodos longos) */}
        {data.map((bucket, index) =>
          index % labelStep === 0 || index === data.length - 1 ? (
            <text
              key={bucket.key}
              x={xAt(index)}
              y={HEIGHT - 10}
              textAnchor="middle"
              fontSize="11"
              fill="var(--muted-foreground)"
            >
              {bucket.label}
            </text>
          ) : null,
        )}

        {/* Área + linha */}
        <path d={areaPath} fill="url(#conversation-area)" className="animate-fade-in" />
        <path
          d={linePath}
          fill="none"
          stroke="var(--chart-1)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray="1"
          pathLength={1}
          className="animate-line-draw"
        />

        {/* Guia vertical pontilhada no hover (o ponto cresce na lista abaixo) */}
        {hovered && hoverIndex !== null && (
          <line
            x1={xAt(hoverIndex)}
            x2={xAt(hoverIndex)}
            y1={PAD.top}
            y2={PAD.top + innerH}
            stroke="var(--border)"
            strokeDasharray="3 3"
            className="animate-fade-in"
          />
        )}

        {/* Pontos finos em todos os dias */}
        {data.map((bucket, index) => (
          <circle
            key={bucket.key}
            cx={xAt(index)}
            cy={yAt(bucket.count)}
            r={index === hoverIndex ? 4.5 : 2.5}
            fill="var(--chart-1)"
            stroke="var(--background)"
            strokeWidth="1.5"
            className="animate-fade-in"
          />
        ))}
      </svg>

      {/* Tooltip (HTML) sobre o ponto do hover */}
      {hovered && hoverIndex !== null && (
        <div
          role="status"
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-lg border border-border bg-popover px-2.5 py-1.5 text-center shadow-xl"
          style={{
            left: `${(xAt(hoverIndex) / WIDTH) * 100}%`,
            top: `${(yAt(hovered.count) / HEIGHT) * 100}%`,
          }}
        >
          <p className="text-xs font-semibold text-foreground">
            {hovered.count} {hovered.count === 1 ? 'conversa' : 'conversas'}
          </p>
          <p className="text-[11px] text-muted-foreground">{hovered.label}</p>
        </div>
      )}

      {/* Tabela para leitores de tela */}
      <table className="sr-only">
        <caption>Conversas por dia no período selecionado</caption>
        <tbody>
          {data.map((bucket) => (
            <tr key={bucket.key}>
              <th scope="row">{bucket.label}</th>
              <td>{bucket.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
