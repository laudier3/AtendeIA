import type { LucideIcon } from 'lucide-react';
import {
  BarChart3,
  Bell,
  CircleCheckBig,
  LayoutDashboard,
  MessageCircle,
  MoreHorizontal,
  Plug,
  Search,
  Settings,
  ShieldCheck,
  TrendingUp,
  Users,
} from 'lucide-react';
import { SectionHeading } from './section-heading';

/*
 * Demonstração visual do painel administrativo (somente apresentação).
 * Todos os números são ilustrativos — o dashboard real chega na Fase 2.
 */

const METRICS: { icon: LucideIcon; label: string; value: string; delta: string }[] = [
  { icon: MessageCircle, label: 'Conversas', value: '1.284', delta: '+12,4%' },
  { icon: Users, label: 'Leads', value: '96', delta: '+8,2%' },
  { icon: CircleCheckBig, label: 'Vendas', value: '32', delta: '+5,7%' },
  { icon: TrendingUp, label: 'Receita', value: 'R$ 24.780', delta: '+14,1%' },
];

const SIDEBAR_NAV: { icon: LucideIcon; label: string; active?: boolean }[] = [
  { icon: LayoutDashboard, label: 'Visão geral', active: true },
  { icon: MessageCircle, label: 'Conversas' },
  { icon: Users, label: 'Leads' },
  { icon: BarChart3, label: 'Relatórios' },
  { icon: Plug, label: 'Integrações' },
  { icon: Settings, label: 'Configurações' },
];

const RECENT = [
  {
    initials: 'MS',
    name: 'Marina Souza',
    message: 'Quero marcar um horário para sexta',
    time: '09:41',
    status: 'Lead',
    statusClass: 'border-primary/25 bg-primary/15 text-primary',
  },
  {
    initials: 'CL',
    name: 'Carlos Lima',
    message: 'Vocês aceitam convênio?',
    time: '08:12',
    status: 'Em andamento',
    statusClass: 'border-amber-300/20 bg-amber-300/10 text-amber-300',
  },
  {
    initials: 'BA',
    name: 'Beatriz Alves',
    message: 'Obrigada! Até amanhã 🙏',
    time: 'ontem',
    status: 'Cliente',
    statusClass: 'border-white/10 bg-white/5 text-muted-foreground',
  },
] as const;

const GROWTH = [
  { label: 'Taxa de resposta', value: '98%', pct: 98 },
  { label: 'Tempo médio de resposta', value: '8s', pct: 78 },
  { label: 'Satisfação dos clientes', value: '4,9/5', pct: 96 },
] as const;

/** Conversas por dia (7 dias) — valores ilustrativos. */
const CHART_POINTS = [
  { day: 'Seg', value: 720 },
  { day: 'Ter', value: 980 },
  { day: 'Qua', value: 860 },
  { day: 'Qui', value: 1180 },
  { day: 'Sex', value: 1340 },
  { day: 'Sáb', value: 1120 },
  { day: 'Dom', value: 1284 },
] as const;

const CHART_W = 680;
const CHART_H = 240;
const CHART_TOP = 40;
const CHART_BOTTOM = 220;
const CHART_MAX = 1600;
const CHART_STEP = 100;

/** Converte valor em y do gráfico. */
function chartY(value: number): number {
  return CHART_BOTTOM - (value / CHART_MAX) * (CHART_BOTTOM - CHART_TOP);
}

/** Caminho suave (Catmull-Rom → Bézier) entre os pontos do gráfico. */
function smoothPath(points: [number, number][]): string {
  const [first, ...rest] = points;
  if (!first) return '';
  const last = rest.at(-1) ?? first;
  let d = `M ${first[0]} ${first[1]}`;
  for (let i = 0; i < rest.length; i++) {
    const p0 = points[i - 1] ?? first;
    const p1 = points[i] ?? first;
    const p2 = rest[i] ?? last;
    const p3 = points[i + 2] ?? last;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2[0]} ${p2[1]}`;
  }
  return d;
}

function MetricCard({ metric }: { metric: (typeof METRICS)[number] }) {
  return (
    <div className="rounded-xl border border-white/8 bg-white/[0.03] p-4">
      <div className="flex items-center justify-between">
        <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
          <metric.icon className="size-4" aria-hidden="true" />
        </span>
        <span className="flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
          <TrendingUp className="size-2.5" aria-hidden="true" />
          {metric.delta}
        </span>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{metric.label}</p>
      <p className="mt-0.5 text-lg font-bold tracking-tight text-foreground">{metric.value}</p>
    </div>
  );
}

function ConversationsChart() {
  const points = CHART_POINTS.map(
    (p, i) => [30 + i * CHART_STEP, chartY(p.value)] as [number, number],
  );
  const [first, ...rest] = points;
  if (!first) return null;
  const last = rest.at(-1) ?? first;
  const peak = rest.reduce((max, p) => (p[1] < max[1] ? p : max), first);
  const line = smoothPath(points);
  const area = `${line} L ${last[0]} ${CHART_BOTTOM} L ${first[0]} ${CHART_BOTTOM} Z`;
  const gridValues = [0, 400, 800, 1200, 1600];

  return (
    <svg
      viewBox={`0 0 ${CHART_W} ${CHART_H}`}
      className="mt-5 w-full"
      role="img"
      aria-label="Gráfico de linha mostrando as conversas por dia nos últimos 7 dias, com pico na sexta-feira e 1.284 conversas hoje"
    >
      <defs>
        <linearGradient id="chart-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.32" />
          <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Grade e eixo Y (discretos) */}
      {gridValues.map((value) => {
        const y = chartY(value);
        return (
          <g key={value}>
            <line
              x1={30}
              x2={CHART_W - 20}
              y1={y}
              y2={y}
              stroke="white"
              strokeOpacity="0.06"
              strokeWidth="1"
            />
            <text
              x={22}
              y={y + 3}
              textAnchor="end"
              fontSize="10"
              fill="currentColor"
              className="text-muted-foreground/70"
            >
              {value === 0
                ? '0'
                : value >= 1000
                  ? `${(value / 1000).toFixed(1).replace('.', ',')}k`
                  : value}
            </text>
          </g>
        );
      })}

      {/* Área preenchida */}
      <path d={area} fill="url(#chart-area)" className="animate-msg-in" />

      {/* Linha da série (2px, pontas arredondadas) */}
      <path
        d={line}
        fill="none"
        stroke="var(--primary)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
        strokeDasharray="1"
        className="animate-line-draw"
      />

      {/* Pico (sexta) */}
      <circle
        cx={peak[0]}
        cy={peak[1]}
        r="3.5"
        fill="var(--primary)"
        stroke="#060a14"
        strokeWidth="1.5"
      />

      {/* Ponto final (hoje) com brilho e rótulo direto */}
      <circle cx={last[0]} cy={last[1]} r="10" fill="var(--primary)" opacity="0.25" />
      <circle
        cx={last[0]}
        cy={last[1]}
        r="5"
        fill="var(--primary)"
        stroke="#060a14"
        strokeWidth="2"
      />
      <text
        x={last[0]}
        y={last[1] - 18}
        textAnchor="middle"
        fontSize="11"
        fontWeight="600"
        fill="currentColor"
        className="text-foreground"
      >
        1.284
      </text>

      {/* Eixo X */}
      {CHART_POINTS.map((p, i) => (
        <text
          key={p.day}
          x={30 + i * CHART_STEP}
          y={CHART_H - 8}
          textAnchor="middle"
          fontSize="10"
          fill="currentColor"
          className="text-muted-foreground/70"
        >
          {p.day}
        </text>
      ))}
    </svg>
  );
}

function ChartCard() {
  return (
    <div className="rounded-xl border border-white/8 bg-white/[0.03] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-foreground">Conversas por dia</h4>
          <p className="mt-0.5 text-xs text-muted-foreground">Últimos 7 dias</p>
        </div>
        <div className="flex rounded-lg border border-white/8 bg-white/5 p-0.5 text-[10px] font-medium">
          <span className="rounded-md bg-primary/15 px-2 py-1 text-primary">7d</span>
          <span className="px-2 py-1 text-muted-foreground">30d</span>
          <span className="px-2 py-1 text-muted-foreground">90d</span>
        </div>
      </div>
      <ConversationsChart />
    </div>
  );
}

function RecentConversations() {
  return (
    <div className="rounded-xl border border-white/8 bg-white/[0.03] p-4 sm:p-5">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="text-sm font-semibold text-foreground">Conversas recentes</h4>
          <p className="mt-0.5 text-xs text-muted-foreground">Atualizado agora há pouco</p>
        </div>
        <MoreHorizontal className="size-4 text-muted-foreground" aria-hidden="true" />
      </div>
      <ul className="mt-4 space-y-3">
        {RECENT.map((row) => (
          <li key={row.name} className="flex items-center gap-3">
            <span
              className="flex size-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary/70 to-emerald-800/70 text-xs font-bold text-primary-foreground"
              aria-hidden="true"
            >
              {row.initials}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <p className="truncate text-sm font-medium text-foreground">{row.name}</p>
                <span className="shrink-0 text-[10px] text-muted-foreground">{row.time}</span>
              </div>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">{row.message}</p>
            </div>
            <span
              className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${row.statusClass}`}
            >
              {row.status}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function GrowthCard() {
  return (
    <div className="rounded-xl border border-white/8 bg-white/[0.03] p-4 sm:p-5">
      <div>
        <h4 className="text-sm font-semibold text-foreground">Indicadores de crescimento</h4>
        <p className="mt-0.5 text-xs text-muted-foreground">Comparado ao mês anterior</p>
      </div>
      <ul className="mt-5 space-y-4">
        {GROWTH.map((item) => (
          <li key={item.label}>
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-xs text-muted-foreground">{item.label}</p>
              <p className="text-sm font-semibold text-foreground">{item.value}</p>
            </div>
            <div
              className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/8"
              role="progressbar"
              aria-label={item.label}
              aria-valuenow={item.pct}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="h-full rounded-full bg-gradient-to-r from-primary/60 to-primary shadow-[0_0_10px_var(--color-primary)]"
                style={{ width: `${item.pct}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-5 flex items-center gap-1.5 rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-xs font-medium text-primary">
        <TrendingUp className="size-3.5" aria-hidden="true" />
        Crescimento de 31% no mês
      </p>
    </div>
  );
}

/** Seção "Demonstração": janela de navegador com o painel administrativo. */
export function DashboardDemo() {
  return (
    <section id="demonstracao" className="scroll-mt-24">
      <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-28">
        <SectionHeading
          badge="Demonstração"
          title="Seu negócio em tempo real"
          description="Acompanhe conversas, leads, vendas e receita em um painel pensado para o dia a dia da sua equipe."
        />

        <p className="mt-8 text-center text-xs text-muted-foreground">
          Exemplo ilustrativo — os números e nomes abaixo são fictícios, só para mostrar como o
          painel funciona.
        </p>

        <div className="relative mx-auto mt-6 max-w-5xl overflow-hidden">
          {/* Glow atrás da janela */}
          <div
            aria-hidden="true"
            className="absolute -inset-x-8 -top-10 -bottom-16 rounded-[3rem] bg-primary/8 blur-3xl"
          />

          {/* Janela de navegador — sempre escura (screenshot do produto):
              a classe `dark` escopa a paleta escura só para este mockup,
              mesmo com o tema claro ativo no resto da página. */}
          <div className="dark relative overflow-hidden rounded-2xl border border-white/10 bg-[#0b1120]/90 shadow-2xl shadow-black/60 backdrop-blur-xl">
            {/* Barra de título */}
            <div className="flex items-center gap-2 border-b border-white/5 px-4 py-3">
              <span className="flex gap-1.5" aria-hidden="true">
                <span className="size-2.5 rounded-full bg-white/15" />
                <span className="size-2.5 rounded-full bg-white/15" />
                <span className="size-2.5 rounded-full bg-white/15" />
              </span>
              <span className="mx-auto flex items-center gap-1.5 rounded-lg bg-white/5 px-3 py-1 text-[11px] text-muted-foreground">
                <ShieldCheck className="size-3 text-primary" aria-hidden="true" />
                smartatende.com
              </span>
              <span className="w-11" aria-hidden="true" />
            </div>

            <div className="flex">
              {/* Menu lateral */}
              <aside className="hidden w-52 shrink-0 flex-col gap-1 border-r border-white/5 p-4 md:flex">
                <div className="mb-3 flex items-center gap-2 px-2">
                  <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                    <MessageCircle className="size-4" aria-hidden="true" />
                  </span>
                  <span className="text-sm font-semibold">smartatende</span>
                </div>
                {SIDEBAR_NAV.map((item) => (
                  <span
                    key={item.label}
                    className={
                      item.active
                        ? 'flex items-center gap-2.5 rounded-lg bg-primary/10 px-3 py-2 text-xs font-medium text-primary ring-1 ring-primary/20'
                        : 'flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground'
                    }
                  >
                    <item.icon className="size-4" aria-hidden="true" />
                    {item.label}
                  </span>
                ))}
                <div className="mt-auto flex items-center gap-2.5 rounded-lg border border-white/8 bg-white/[0.03] px-2.5 py-2">
                  <span
                    className="flex size-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary/70 to-emerald-800/70 text-[10px] font-bold text-primary-foreground"
                    aria-hidden="true"
                  >
                    AC
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-foreground">Ana Costa</p>
                    <p className="text-[10px] text-muted-foreground">Proprietária</p>
                  </div>
                </div>
              </aside>

              {/* Conteúdo */}
              <div className="flex-1 space-y-4 p-4 sm:space-y-5 sm:p-6">
                {/* Topo */}
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold text-foreground sm:text-lg">
                      Visão geral
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      Olá, Ana 👋 — tudo funcionando bem
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="hidden items-center gap-2 rounded-lg border border-white/8 bg-white/5 px-3 py-1.5 text-xs text-muted-foreground sm:flex">
                      <Search className="size-3.5" aria-hidden="true" />
                      Buscar…
                    </span>
                    <span className="relative flex size-8 items-center justify-center rounded-lg border border-white/8 bg-white/5 text-muted-foreground">
                      <Bell className="size-4" aria-hidden="true" />
                      <span
                        className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary shadow-[0_0_6px_var(--color-primary)]"
                        aria-hidden="true"
                      />
                    </span>
                    <span
                      className="flex size-8 items-center justify-center rounded-lg bg-gradient-to-br from-primary/70 to-emerald-800/70 text-[10px] font-bold text-primary-foreground"
                      aria-hidden="true"
                    >
                      AC
                    </span>
                  </div>
                </div>

                {/* Métricas */}
                <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                  {METRICS.map((metric) => (
                    <MetricCard key={metric.label} metric={metric} />
                  ))}
                </div>

                {/* Gráfico + indicadores */}
                <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
                  <ChartCard />
                  <GrowthCard />
                </div>

                {/* Conversas recentes */}
                <RecentConversations />
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
