import type { Metadata } from 'next';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, MessageSquareOff, Star } from 'lucide-react';

import {
  DistributionChart,
  EvolutionChart,
  RatingStars,
} from '@/components/painel/avaliacoes/evaluation-charts';
import { EvaluationFilters } from '@/components/painel/avaliacoes/evaluation-filters';
import { EvaluationSummary } from '@/components/painel/avaliacoes/evaluation-summary';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';
import {
  getEvaluationStats,
  listEvaluationFilterOptions,
  listEvaluations,
  type EvaluationFilters as EvaluationFiltersInput,
} from '@/lib/evaluations/evaluations';

export const metadata: Metadata = { title: 'Avaliações' };

type SearchParams = Promise<
  Partial<
    Record<
      | 'from'
      | 'to'
      | 'channel'
      | 'type'
      | 'rating'
      | 'professionalId'
      | 'serviceId'
      | 'search'
      | 'page',
      string | string[]
    >
  >
>;

const VALID_CHANNELS = ['WHATSAPP', 'PANEL'];
const VALID_TYPES = ['AI_SERVICE', 'BOOKING', 'SERVICE'];
const VALID_RATINGS = ['1', '2', '3', '4', '5'];

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Lê e valida os filtros da URL (allowlist — nunca passa string livre). */
async function parseEvaluationFilters(searchParams: SearchParams): Promise<{
  filters: EvaluationFiltersInput;
  page: number;
}> {
  const params = await searchParams;
  const channel = first(params.channel);
  const type = first(params.type);
  const rating = first(params.rating);
  const professionalId = first(params.professionalId);
  const serviceId = first(params.serviceId);
  const from = first(params.from);
  const to = first(params.to);
  const search = first(params.search);
  const page = Number(first(params.page) ?? '1');

  return {
    filters: {
      ...(channel && VALID_CHANNELS.includes(channel)
        ? { channel: channel as 'WHATSAPP' | 'PANEL' }
        : {}),
      ...(type && VALID_TYPES.includes(type)
        ? { type: type as 'AI_SERVICE' | 'BOOKING' | 'SERVICE' }
        : {}),
      ...(rating && VALID_RATINGS.includes(rating)
        ? { rating: Number(rating) as 1 | 2 | 3 | 4 | 5 }
        : {}),
      ...(professionalId ? { professionalId: professionalId.slice(0, 64) } : {}),
      ...(serviceId ? { serviceId: serviceId.slice(0, 64) } : {}),
      ...(from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? { from } : {}),
      ...(to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? { to } : {}),
      ...(search ? { search: search.slice(0, 100) } : {}),
    },
    page: Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1,
  };
}

const TYPE_LABELS: Record<string, string> = {
  AI_SERVICE: 'Atendimento da IA',
  BOOKING: 'Agendamento',
  SERVICE: 'Serviço concluído',
};

const DATE_TIME_FORMAT = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  dateStyle: 'short',
  timeStyle: 'short',
});

/** Link de paginação preservando os filtros atuais. */
function pageHref(baseParams: URLSearchParams, page: number): string {
  const params = new URLSearchParams(baseParams);
  if (page > 1) params.set('page', String(page));
  else params.delete('page');
  const qs = params.toString();
  return qs ? `/painel/avaliacoes?${qs}` : '/painel/avaliacoes';
}

/**
 * Avaliações dos clientes (§5): KPIs reais (total, média, % positivas
 * 4–5 documentada na UI, distribuição 1–5, convites sem resposta),
 * evolução no período, filtros, tabela com busca e resumo por IA com
 * disclaimer de amostra. Papéis de gestão apenas — a action e a página
 * revalidam a permissão no servidor.
 */
export default async function EvaluationsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireTenantSession();
  const tenantId = user.tenant.id;
  if (!canManageTenant(user.tenant.role)) {
    return (
      <section
        aria-label="Avaliações"
        className="rounded-2xl border border-border/60 bg-card/60 p-6"
      >
        <p className="text-sm text-muted-foreground">
          Apenas Dono, Admin e Gerente têm acesso às avaliações dos clientes.
        </p>
      </section>
    );
  }

  const { filters, page } = await parseEvaluationFilters(searchParams);
  const [stats, listing, options] = await Promise.all([
    getEvaluationStats(tenantId, filters),
    listEvaluations(tenantId, filters, page),
    listEvaluationFilterOptions(tenantId),
  ]);

  // Params crus para os links de paginação (preservam os filtros validados
  // na URL atual sem revalidar aqui).
  const params = await searchParams;
  const pageParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    const single = Array.isArray(value) ? value[0] : value;
    if (single) pageParams.set(key, single);
  }

  const totalPages = Math.max(1, Math.ceil(listing.total / 50));

  const kpis = [
    {
      label: 'Total de avaliações',
      value: String(stats.total),
      hint: 'no período filtrado',
    },
    {
      label: 'Nota média',
      value: stats.average !== null ? stats.average.toFixed(1) : '—',
      hint: 'escala de 1 a 5',
    },
    {
      label: 'Avaliações positivas',
      value: stats.total > 0 ? `${stats.positivePercent ?? 0}%` : '—',
      hint: `notas 4 e 5 — ${stats.positiveCount} avaliação(ões)`,
    },
    {
      label: 'Convites sem resposta',
      value: String(stats.unansweredInvites),
      hint: 'registrados, sem nota inventada',
    },
  ];

  return (
    <div className="space-y-4">
      <section
        aria-label="Avaliações"
        className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600 ring-1 ring-amber-500/20 dark:text-amber-400">
            <Star className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold tracking-tight">Avaliações dos clientes</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Notas 1–5 coletadas após o atendimento da IA, o agendamento e a conclusão de serviços
              — por WhatsApp (resposta numérica) e pelo painel (estrelas).
            </p>
          </div>
        </div>
      </section>

      <section aria-label="Indicadores" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.map((kpi) => (
          <div key={kpi.label} className="rounded-2xl border border-border/60 bg-card/60 p-4">
            <p className="text-xs font-medium text-muted-foreground">{kpi.label}</p>
            <p className="mt-1 text-2xl font-bold tracking-tight text-foreground">{kpi.value}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{kpi.hint}</p>
          </div>
        ))}
      </section>

      <section aria-label="Gráficos" className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-border/60 bg-card/60 p-4">
          <DistributionChart distribution={stats.distribution} total={stats.total} />
        </div>
        <div className="rounded-2xl border border-border/60 bg-card/60 p-4">
          <EvolutionChart evolution={stats.evolution} />
        </div>
      </section>

      <section aria-label="Filtros" className="rounded-2xl border border-border/60 bg-card/60 p-4">
        <EvaluationFilters options={options} />
      </section>

      <section
        aria-label="Avaliações registradas"
        className="rounded-2xl border border-border/60 bg-card/60 p-4"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-sm font-semibold tracking-tight">
            Avaliações registradas
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {listing.total} no total
            </span>
          </p>
        </div>

        {listing.items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border/60 p-8 text-center">
            <MessageSquareOff className="size-6 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm text-muted-foreground">
              Nenhuma avaliação registrada
              {Object.keys(filters).length > 0 ? ' com esses filtros' : ' ainda'}.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="border-b border-border/60 text-xs text-muted-foreground">
                  <th className="pb-2 pr-3 font-medium">Data</th>
                  <th className="pb-2 pr-3 font-medium">Cliente</th>
                  <th className="pb-2 pr-3 font-medium">Tipo</th>
                  <th className="pb-2 pr-3 font-medium">Canal</th>
                  <th className="pb-2 pr-3 font-medium">Profissional</th>
                  <th className="pb-2 pr-3 font-medium">Serviço</th>
                  <th className="pb-2 pr-3 font-medium">Nota</th>
                  <th className="pb-2 font-medium">Comentário</th>
                </tr>
              </thead>
              <tbody>
                {listing.items.map((item) => (
                  <tr key={item.id} className="border-b border-border/40 align-top last:border-0">
                    <td className="whitespace-nowrap py-2.5 pr-3 text-xs text-muted-foreground">
                      {DATE_TIME_FORMAT.format(item.createdAt)}
                    </td>
                    <td className="py-2.5 pr-3 text-foreground">{item.contactName ?? '—'}</td>
                    <td className="py-2.5 pr-3 text-xs text-muted-foreground">
                      {TYPE_LABELS[item.type] ?? item.type}
                    </td>
                    <td className="py-2.5 pr-3 text-xs text-muted-foreground">
                      {item.channel === 'WHATSAPP' ? 'WhatsApp' : 'Painel'}
                    </td>
                    <td className="py-2.5 pr-3 text-foreground">{item.professionalName ?? '—'}</td>
                    <td className="py-2.5 pr-3 text-foreground">{item.serviceName ?? '—'}</td>
                    <td className="py-2.5 pr-3">
                      <RatingStars rating={item.rating} />
                    </td>
                    <td className="max-w-72 py-2.5 text-xs leading-relaxed text-foreground">
                      {item.comment ?? <span className="text-muted-foreground">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 ? (
          <div className="mt-3 flex items-center justify-between gap-2 text-sm">
            {page > 1 ? (
              <Link
                href={pageHref(pageParams, page - 1)}
                className="inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
              >
                <ChevronLeft className="size-4" aria-hidden="true" />
                Anterior
              </Link>
            ) : (
              <span />
            )}
            <span className="text-xs text-muted-foreground">
              Página {page} de {totalPages}
            </span>
            {page < totalPages ? (
              <Link
                href={pageHref(pageParams, page + 1)}
                className="inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
              >
                Próxima
                <ChevronRight className="size-4" aria-hidden="true" />
              </Link>
            ) : (
              <span />
            )}
          </div>
        ) : null}
      </section>

      <EvaluationSummary totalEvaluations={stats.total} />
    </div>
  );
}
