'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Search, X } from 'lucide-react';

import { Button } from '@smartatende/ui';

const SELECT_CLASS =
  'h-9 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';
const INPUT_CLASS = SELECT_CLASS;

export type EvaluationFilterOptions = {
  professionals: { id: string; name: string }[];
  services: { id: string; name: string }[];
};

const TYPE_OPTIONS = [
  { value: '', label: 'Todos os tipos' },
  { value: 'AI_SERVICE', label: 'Atendimento da IA' },
  { value: 'BOOKING', label: 'Agendamento' },
  { value: 'SERVICE', label: 'Serviço concluído' },
];

const CHANNEL_OPTIONS = [
  { value: '', label: 'Todos os canais' },
  { value: 'WHATSAPP', label: 'WhatsApp' },
  { value: 'PANEL', label: 'Painel' },
];

const RATING_OPTIONS = [
  { value: '', label: 'Todas as notas' },
  { value: '5', label: '5 estrelas' },
  { value: '4', label: '4 estrelas' },
  { value: '3', label: '3 estrelas' },
  { value: '2', label: '2 estrelas' },
  { value: '1', label: '1 estrela' },
];

/**
 * Filtros das avaliações: form GET (estado na URL, compartilhável) —
 * período, canal, tipo, nota, profissional e serviço + busca. Limpar
 * volta para a página sem query.
 */
export function EvaluationFilters({ options }: { options: EvaluationFilterOptions }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const hasFilters = [...searchParams.keys()].some((key) => key !== 'page');

  return (
    <form
      action={(formData) => {
        const params = new URLSearchParams();
        for (const key of [
          'from',
          'to',
          'channel',
          'type',
          'rating',
          'professionalId',
          'serviceId',
          'search',
        ]) {
          const value = String(formData.get(key) ?? '').trim();
          if (value) params.set(key, value);
        }
        router.replace(
          params.size > 0 ? `/painel/avaliacoes?${params.toString()}` : '/painel/avaliacoes',
        );
      }}
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
    >
      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        De
        <input
          type="date"
          name="from"
          defaultValue={searchParams.get('from') ?? ''}
          className={INPUT_CLASS}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        Até
        <input
          type="date"
          name="to"
          defaultValue={searchParams.get('to') ?? ''}
          className={INPUT_CLASS}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        Canal
        <select
          name="channel"
          defaultValue={searchParams.get('channel') ?? ''}
          className={SELECT_CLASS}
        >
          {CHANNEL_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        Tipo
        <select name="type" defaultValue={searchParams.get('type') ?? ''} className={SELECT_CLASS}>
          {TYPE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        Nota
        <select
          name="rating"
          defaultValue={searchParams.get('rating') ?? ''}
          className={SELECT_CLASS}
        >
          {RATING_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        Profissional
        <select
          name="professionalId"
          defaultValue={searchParams.get('professionalId') ?? ''}
          className={SELECT_CLASS}
        >
          <option value="">Todos</option>
          {options.professionals.map((professional) => (
            <option key={professional.id} value={professional.id}>
              {professional.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        Serviço
        <select
          name="serviceId"
          defaultValue={searchParams.get('serviceId') ?? ''}
          className={SELECT_CLASS}
        >
          <option value="">Todos</option>
          {options.services.map((service) => (
            <option key={service.id} value={service.id}>
              {service.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        Buscar
        <input
          type="search"
          name="search"
          defaultValue={searchParams.get('search') ?? ''}
          placeholder="Comentário ou cliente…"
          className={INPUT_CLASS}
          maxLength={100}
        />
      </label>
      <div className="flex items-end gap-2">
        <Button type="submit" size="sm">
          <Search className="size-4" data-icon="inline-start" aria-hidden="true" />
          Filtrar
        </Button>
        {hasFilters ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => router.replace('/painel/avaliacoes')}
          >
            <X className="size-4" data-icon="inline-start" aria-hidden="true" />
            Limpar
          </Button>
        ) : null}
      </div>
    </form>
  );
}
