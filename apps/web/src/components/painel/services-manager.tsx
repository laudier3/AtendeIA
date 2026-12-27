'use client';

import { useActionState, useEffect, useMemo, useRef, useState } from 'react';
import { CirclePlus, Copy, Loader2, Pencil, Search } from 'lucide-react';

import { Badge, Button, cn } from '@smartatende/ui';
import {
  duplicateServiceAction,
  saveServiceAction,
  toggleServiceAction,
  type ServiceActionState,
} from '@/app/actions/services';
import { Banner } from '@/components/auth/fields';
import type { ServiceView } from '@/lib/agenda/services';
import { parsePriceTextToCents } from '@/lib/format';

const INPUT_CLASS =
  'h-10 w-full rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';
const LABEL_CLASS = 'flex flex-col gap-1 text-xs font-medium text-muted-foreground';

const KIND_LABELS: Record<ServiceView['kind'], string> = {
  SERVICE: 'Serviço',
  PRODUCT: 'Produto',
  BOTH: 'Serviço e produto',
};

const KIND_BADGE_CLASS: Record<ServiceView['kind'], string> = {
  SERVICE: 'bg-sky-500/10 text-sky-700 ring-sky-500/20 dark:text-sky-400',
  PRODUCT: 'bg-violet-500/10 text-violet-700 ring-violet-500/20 dark:text-violet-400',
  BOTH: 'bg-emerald-500/10 text-emerald-700 ring-emerald-500/20 dark:text-emerald-400',
};

const MODALITY_LABELS: Record<ServiceView['modality'], string> = {
  IN_PERSON: 'Presencial',
  ONLINE: 'Online',
  HOME_VISIT: 'Domiciliar',
  OTHER: 'Outra',
};

function formatPrice(cents: number | null): string {
  if (cents === null) return 'sob consulta';
  return `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;
}

function formatDuration(minutes: number | null): string {
  if (minutes === null) return '—';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours}h${String(rest).padStart(2, '0')}` : `${hours}h`;
}

export type ServicesManagerView = ServiceView & { categories: string[] };

/**
 * Catálogo central de serviços (Fase 12): CRUD + duplicar + ativar/
 * desativar + busca + organização por categoria. Serviço × produto é
 * escolha da EMPRESA (produto puro nunca vira agendamento); duração e
 * intervalo são opcionais (e-commerce não tem duração de atendimento).
 * Tudo revalidado no servidor — o client só serializa formulários.
 */
export function ServicesManager({
  services,
  categories,
  canEdit,
}: {
  services: readonly ServiceView[];
  categories: readonly string[];
  canEdit: boolean;
}) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<ServiceView | 'create' | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  /** Fecha o formulário; em caso de sucesso mostra a confirmação na lista. */
  const closeForm = (message?: string) => {
    setEditing(null);
    if (message) {
      setFlash(message);
      window.setTimeout(() => setFlash(null), 6000);
    }
  };

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return services.filter(
      (service) =>
        (showInactive || service.active) &&
        (!category || service.category === category) &&
        (!term ||
          service.name.toLowerCase().includes(term) ||
          (service.description ?? '').toLowerCase().includes(term)),
    );
  }, [services, search, category, showInactive]);

  const grouped = useMemo(() => {
    const map = new Map<string, ServiceView[]>();
    for (const service of filtered) {
      const key = service.category ?? 'Sem categoria';
      const list = map.get(key) ?? [];
      list.push(service);
      map.set(key, list);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b, 'pt-BR'));
  }, [filtered]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {services.length === 0
            ? 'Nenhum serviço cadastrado — o catálogo alimenta a agenda, os profissionais e a IA.'
            : 'O catálogo é a fonte única da agenda, dos procedimentos por profissional e da IA.'}
        </p>
        {canEdit ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => setEditing(editing === 'create' ? null : 'create')}
          >
            <CirclePlus className="size-4" data-icon="inline-start" aria-hidden="true" />
            Novo serviço
          </Button>
        ) : null}
      </div>

      {flash ? (
        <p
          role="status"
          className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-primary"
        >
          {flash}
        </p>
      ) : null}

      {canEdit && editing === 'create' ? (
        <div className="rounded-xl border border-border/60 bg-background/40 p-4">
          <h4 className="text-sm font-semibold tracking-tight">Cadastrar serviço</h4>
          <div className="mt-3">
            <ServiceForm mode="create" onDone={closeForm} />
          </div>
        </div>
      ) : null}

      {(services.length > 0 || showInactive) && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Buscar serviço ou produto…"
              className={cn(INPUT_CLASS, 'pl-9')}
              maxLength={100}
              aria-label="Buscar serviço ou produto"
            />
          </div>
          <select
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            className={cn(INPUT_CLASS, 'w-auto min-w-44')}
            aria-label="Filtrar por categoria"
          >
            <option value="">Todas as categorias</option>
            {categories.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(event) => setShowInactive(event.target.checked)}
              className="size-4 rounded border-border accent-primary"
            />
            Mostrar inativos
          </label>
        </div>
      )}

      {grouped.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
          Nenhum item encontrado.
        </p>
      ) : (
        grouped.map(([groupName, items]) => (
          <div key={groupName} className="space-y-3">
            {grouped.length > 1 || groupName !== 'Sem categoria' ? (
              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {groupName}
              </h4>
            ) : null}
            <ul className="space-y-3">
              {items.map((service) => (
                <li
                  key={service.id}
                  className={cn(
                    'rounded-2xl border border-border/60 bg-card/60 p-4',
                    !service.active && 'opacity-70',
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
                        <span className="truncate">{service.name}</span>
                        <Badge className={cn('ring-1', KIND_BADGE_CLASS[service.kind])}>
                          {KIND_LABELS[service.kind]}
                        </Badge>
                        <Badge className="bg-muted text-muted-foreground">
                          {MODALITY_LABELS[service.modality]}
                        </Badge>
                        {!service.active ? (
                          <Badge className="bg-muted text-muted-foreground">Inativo</Badge>
                        ) : null}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {service.promoPriceCents !== null && service.promoPriceCents > 0 ? (
                          <>
                            <span className="font-medium text-primary">
                              {formatPrice(service.promoPriceCents)}
                            </span>{' '}
                            <span className="line-through">{formatPrice(service.priceCents)}</span>
                          </>
                        ) : (
                          formatPrice(service.priceCents)
                        )}
                        {service.durationMinutes !== null
                          ? ` — ${formatDuration(service.durationMinutes)}`
                          : ''}
                        {service.gapMinutes !== null
                          ? ` — intervalo de ${formatDuration(service.gapMinutes)}`
                          : ''}
                        {service.professionalCount > 0
                          ? ` — ${service.professionalCount} profissional(is) vinculado(s)`
                          : ''}
                        {service.sku ? ` — SKU ${service.sku}` : ''}
                        {service.stockQuantity !== null
                          ? ` — ${service.stockQuantity === 0 ? 'esgotado' : `estoque ${service.stockQuantity}`}`
                          : ''}
                      </p>
                      {service.description ? (
                        <p className="mt-1 line-clamp-2 max-w-xl text-xs leading-relaxed text-foreground">
                          {service.description}
                        </p>
                      ) : null}
                      {service.requirements ? (
                        <p className="mt-1 line-clamp-2 max-w-xl text-xs leading-relaxed text-amber-700 dark:text-amber-400">
                          Requisitos: {service.requirements}
                        </p>
                      ) : null}
                    </div>

                    {canEdit ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setEditing(
                              editing !== 'create' && editing?.id === service.id ? null : service,
                            )
                          }
                        >
                          <Pencil className="size-4" data-icon="inline-start" aria-hidden="true" />
                          Editar
                        </Button>
                        <DuplicateButton serviceId={service.id} />
                        <ToggleButton service={service} />
                      </div>
                    ) : null}
                  </div>

                  {canEdit && editing !== 'create' && editing?.id === service.id ? (
                    <div className="mt-4 border-t border-border/60 pt-4">
                      <ServiceForm mode="edit" service={service} onDone={closeForm} />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </div>
  );
}

/** Formulário de criação/edição — todos os campos do catálogo. Preço em
 * texto pt-BR convertido a centavos no client (evita NaN no server). */
function ServiceForm({
  mode,
  service,
  onDone,
}: {
  mode: 'create' | 'edit';
  service?: ServiceView;
  onDone?: (message?: string) => void;
}) {
  const [priceText, setPriceText] = useState(
    service?.priceCents != null ? (service.priceCents / 100).toFixed(2).replace('.', ',') : '',
  );
  const [state, action, isPending] = useActionState<ServiceActionState, FormData>(
    saveServiceAction,
    {},
  );
  // Salvar com sucesso fecha o formulário (a mensagem aparece na lista).
  const doneHandledRef = useRef(false);
  useEffect(() => {
    if (state.ok && !doneHandledRef.current) {
      doneHandledRef.current = true;
      onDone?.(state.message ?? 'Salvo com sucesso.');
    }
  }, [state, onDone]);

  // priceText → centavos. Parser central em lib/format (aceita "99,90",
  // "99.90", "9.990,00"). Vazio = sob consulta; preenchido e inválido
  // bloqueia o envio com mensagem clara — nunca salva errado em silêncio.
  const priceTextTrimmed = priceText.trim();
  const priceError = useMemo(() => {
    if (priceTextTrimmed === '') return null;
    return parsePriceTextToCents(priceTextTrimmed) === null
      ? 'Preço inválido. Use apenas números, por exemplo 99,90 ou 99.90'
      : null;
  }, [priceTextTrimmed]);
  const priceCents = useMemo(() => {
    if (priceTextTrimmed === '') return '';
    const cents = parsePriceTextToCents(priceTextTrimmed);
    return cents === null ? '' : String(cents);
  }, [priceTextTrimmed]);

  // Preço promocional: mesma regra do preço (parser central).
  const [promoText, setPromoText] = useState(
    service?.promoPriceCents != null
      ? (service.promoPriceCents / 100).toFixed(2).replace('.', ',')
      : '',
  );
  const promoTextTrimmed = promoText.trim();
  const promoError = useMemo(() => {
    if (promoTextTrimmed === '') return null;
    return parsePriceTextToCents(promoTextTrimmed) === null
      ? 'Preço promocional inválido. Use apenas números, por exemplo 79,90'
      : null;
  }, [promoTextTrimmed]);
  const promoCents = useMemo(() => {
    if (promoTextTrimmed === '') return '';
    const cents = parsePriceTextToCents(promoTextTrimmed);
    return cents === null ? '' : String(cents);
  }, [promoTextTrimmed]);

  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      {mode === 'edit' && service ? (
        <input type="hidden" name="serviceId" value={service.id} />
      ) : null}
      <input type="hidden" name="priceCents" value={priceCents} />
      <input type="hidden" name="promoPriceCents" value={promoCents} />

      <label className={cn(LABEL_CLASS, 'sm:col-span-2')}>
        Nome *
        <input
          name="name"
          defaultValue={service?.name ?? ''}
          maxLength={120}
          required
          className={INPUT_CLASS}
        />
        {state.errors?.name ? (
          <span className="text-[11px] text-destructive">{state.errors.name[0]}</span>
        ) : null}
      </label>

      <label className={cn(LABEL_CLASS, 'sm:col-span-2')}>
        Descrição
        <textarea
          name="description"
          defaultValue={service?.description ?? ''}
          rows={2}
          maxLength={500}
          className={cn(INPUT_CLASS, 'h-auto resize-y py-2')}
        />
      </label>

      <label className={LABEL_CLASS}>
        Categoria
        <input
          name="category"
          defaultValue={service?.category ?? ''}
          maxLength={120}
          placeholder="ex.: Consultas, Cortes, Suporte"
          className={INPUT_CLASS}
        />
      </label>
      <label className={LABEL_CLASS}>
        Segmento
        <input
          name="segment"
          defaultValue={service?.segment ?? ''}
          maxLength={120}
          placeholder="ex.: Odontologia, Beleza, E-commerce"
          className={INPUT_CLASS}
        />
      </label>

      <label className={LABEL_CLASS}>
        Tipo *
        <select name="kind" defaultValue={service?.kind ?? 'SERVICE'} className={INPUT_CLASS}>
          <option value="SERVICE">Serviço (agendável)</option>
          <option value="PRODUCT">Produto (venda, sem agendamento)</option>
          <option value="BOTH">Serviço e produto</option>
        </select>
      </label>
      <label className={LABEL_CLASS}>
        Modalidade
        <select
          name="modality"
          defaultValue={service?.modality ?? 'IN_PERSON'}
          className={INPUT_CLASS}
        >
          <option value="IN_PERSON">Presencial</option>
          <option value="ONLINE">Online</option>
          <option value="HOME_VISIT">Domiciliar</option>
          <option value="OTHER">Outra</option>
        </select>
      </label>

      <label className={LABEL_CLASS}>
        Preço (R$)
        <input
          value={priceText}
          onChange={(event) => setPriceText(event.target.value)}
          inputMode="decimal"
          placeholder="vazio = sob consulta"
          aria-invalid={priceError ? true : undefined}
          className={cn(INPUT_CLASS, priceError && 'border-destructive focus:ring-destructive/30')}
        />
        {priceError ? <span className="text-[11px] text-destructive">{priceError}</span> : null}
      </label>
      <label className={LABEL_CLASS}>
        Duração (min)
        <input
          type="number"
          name="durationMinutes"
          defaultValue={service?.durationMinutes ?? ''}
          min={1}
          max={1440}
          placeholder="vazio = sem duração fixa"
          className={INPUT_CLASS}
        />
      </label>

      <label className={cn(LABEL_CLASS, 'sm:col-span-2')}>
        Intervalo após o atendimento (min)
        <input
          type="number"
          name="gapMinutes"
          defaultValue={service?.gapMinutes ?? ''}
          min={0}
          max={1440}
          placeholder="vazio = usa o padrão da agenda"
          className={INPUT_CLASS}
        />
      </label>

      <label className={cn(LABEL_CLASS, 'sm:col-span-2')}>
        Requisitos e orientações (visíveis ao cliente e à IA)
        <textarea
          name="requirements"
          defaultValue={service?.requirements ?? ''}
          rows={2}
          maxLength={500}
          className={cn(INPUT_CLASS, 'h-auto resize-y py-2')}
        />
      </label>

      <label className={cn(LABEL_CLASS, 'sm:col-span-2')}>
        Observações internas (nunca aparecem para cliente/IA)
        <textarea
          name="internalNotes"
          defaultValue={service?.internalNotes ?? ''}
          rows={2}
          maxLength={500}
          className={cn(INPUT_CLASS, 'h-auto resize-y py-2')}
        />
      </label>

      {/* ── Campos de produto (e-commerce) — usados quando o item é
          vendido na loja pública; ignorados por serviço agendável puro. */}
      <div className="sm:col-span-2">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Loja (para produtos)
        </p>
        <p className="text-[11px] text-muted-foreground">
          Preencha quando o item for vendido pela sua loja pública.
        </p>
      </div>

      <label className={LABEL_CLASS}>
        SKU (código do produto)
        <input
          name="sku"
          defaultValue={service?.sku ?? ''}
          maxLength={40}
          placeholder="ex.: CAM-P-001"
          className={INPUT_CLASS}
        />
      </label>
      <label className={LABEL_CLASS}>
        Estoque (unidades)
        <input
          type="number"
          name="stockQuantity"
          defaultValue={service?.stockQuantity ?? ''}
          min={0}
          max={1000000}
          placeholder="vazio = sem controle de estoque"
          className={INPUT_CLASS}
        />
      </label>
      <label className={cn(LABEL_CLASS, 'sm:col-span-2')}>
        Preço promocional (R$)
        <input
          value={promoText}
          onChange={(event) => setPromoText(event.target.value)}
          inputMode="decimal"
          placeholder="vazio = sem promoção"
          aria-invalid={promoError ? true : undefined}
          className={cn(INPUT_CLASS, promoError && 'border-destructive focus:ring-destructive/30')}
        />
        {promoError ? <span className="text-[11px] text-destructive">{promoError}</span> : null}
      </label>
      <label className={cn(LABEL_CLASS, 'sm:col-span-2')}>
        Foto do produto (link https)
        <input
          name="imageUrl"
          defaultValue={service?.imageUrl ?? ''}
          maxLength={500}
          inputMode="url"
          placeholder="https://… (a imagem aparece na loja pública)"
          className={INPUT_CLASS}
        />
      </label>
      <div className="sm:col-span-2">
        <VariationsField defaultValue={service?.variations} />
      </div>

      <div className="flex items-center gap-2 sm:col-span-2">
        <Button type="submit" disabled={isPending || priceError !== null || promoError !== null}>
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : mode === 'create' ? (
            'Cadastrar'
          ) : (
            'Salvar alterações'
          )}
        </Button>
        {onDone ? (
          <Button type="button" variant="ghost" onClick={() => onDone()}>
            Cancelar
          </Button>
        ) : null}
        {state.message ? (
          <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
        ) : null}
      </div>
    </form>
  );
}

/** Variações de produto (ex.: Tamanho P/M/G, Cor) — builder simples em
 * pt-BR: nome + valores separados por vírgula. Serializa para o campo
 * oculto `variations` como JSON validado na action (nunca texto técnico). */
type VariationDraft = { id: string; name: string; values: string };

function VariationsField({ defaultValue }: { defaultValue?: unknown }) {
  const parsed = useMemo(() => {
    if (!Array.isArray(defaultValue)) return [];
    return defaultValue
      .filter(
        (item): item is { name: string; values: string[] } =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as { name?: unknown }).name === 'string' &&
          Array.isArray((item as { values?: unknown }).values) &&
          (item as { values: unknown[] }).values.every((value) => typeof value === 'string'),
      )
      .map((item, index) => ({
        id: String(index),
        name: item.name,
        values: item.values.join(', '),
      }));
  }, [defaultValue]);
  const [rows, setRows] = useState<VariationDraft[]>(parsed);

  const serialized = useMemo(() => {
    const cleaned = rows
      .map((row) => ({
        name: row.name.trim(),
        values: row.values
          .split(',')
          .map((value) => value.trim())
          .filter((value) => value !== ''),
      }))
      .filter((row) => row.name !== '' && row.values.length > 0);
    return cleaned.length > 0 ? JSON.stringify(cleaned) : '';
  }, [rows]);

  function patch(id: string, patch: Partial<VariationDraft>) {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  return (
    <div className="space-y-2">
      <span className="text-xs font-medium text-muted-foreground">
        Variações (opcional — ex.: tamanho, cor)
      </span>
      <input type="hidden" name="variations" value={serialized} />
      {rows.map((row) => (
        <div key={row.id} className="flex items-center gap-2">
          <input
            value={row.name}
            onChange={(event) => patch(row.id, { name: event.target.value })}
            maxLength={40}
            placeholder="Nome (ex.: Tamanho)"
            aria-label="Nome da variação"
            className={cn(INPUT_CLASS, 'flex-1')}
          />
          <input
            value={row.values}
            onChange={(event) => patch(row.id, { values: event.target.value })}
            maxLength={200}
            placeholder="Valores separados por vírgula (ex.: P, M, G)"
            aria-label="Valores da variação"
            className={cn(INPUT_CLASS, 'flex-[2]')}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}
            aria-label="Remover variação"
          >
            ×
          </Button>
        </div>
      ))}
      {rows.length < 3 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            setRows((current) => [...current, { id: crypto.randomUUID(), name: '', values: '' }])
          }
        >
          Adicionar variação
        </Button>
      ) : null}
    </div>
  );
}

/** Duplicar: copia o catálogo SEM vínculos de profissional. */
function DuplicateButton({ serviceId }: { serviceId: string }) {
  const [state, action, isPending] = useActionState<ServiceActionState, FormData>(
    duplicateServiceAction,
    {},
  );
  return (
    <form action={action} className="contents">
      <input type="hidden" name="serviceId" value={serviceId} />
      <Button type="submit" variant="ghost" size="sm" disabled={isPending}>
        <Copy className="size-4" data-icon="inline-start" aria-hidden="true" />
        Duplicar
      </Button>
      {state.message && !state.ok ? <span className="sr-only">{state.message}</span> : null}
    </form>
  );
}

/** Ativar/desativar sem apagar histórico (agendamentos/vínculos ficam). */
function ToggleButton({ service }: { service: ServiceView }) {
  const [state, action, isPending] = useActionState<ServiceActionState, FormData>(
    toggleServiceAction,
    {},
  );
  return (
    <form action={action} className="contents">
      <input type="hidden" name="serviceId" value={service.id} />
      <input type="hidden" name="active" value={service.active ? 'false' : 'true'} />
      <Button
        type="submit"
        variant={service.active ? 'outline' : 'default'}
        size="sm"
        disabled={isPending}
        className={cn(!service.active && 'bg-emerald-600 text-white hover:bg-emerald-700')}
      >
        {isPending ? '…' : service.active ? 'Desativar' : 'Ativar'}
      </Button>
      {state.message && !state.ok ? <span className="sr-only">{state.message}</span> : null}
    </form>
  );
}
