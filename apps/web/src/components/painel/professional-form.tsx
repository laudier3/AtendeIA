'use client';

import { useActionState, useEffect, useMemo, useRef, useState } from 'react';
import { CirclePlus, Loader2, Search, X } from 'lucide-react';

import { Badge, Button } from '@smartatende/ui';
import {
  createProfessionalAction,
  updateProfessionalAction,
  type ProfessionalActionState,
} from '@/app/actions/agenda';
import { quickCreateServiceAction, type ServiceActionState } from '@/app/actions/services';
import { Banner } from '@/components/auth/fields';
import { ProfessionalPhotoField } from '@/components/painel/agenda/professional-photo-field';
import { parsePriceTextToCents } from '@/lib/format';

const INPUT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

export type ServiceOption = {
  id: string;
  name: string;
  kind?: 'SERVICE' | 'PRODUCT' | 'BOTH';
  category?: string | null;
};

/** Vínculo em edição — override vazio/'' = herda do serviço. */
export type ProfessionalServiceLinkView = {
  id: string;
  name: string;
  linkId: string;
  durationMinutes: number | null;
  gapMinutes: number | null;
  priceCents: number | null;
  available: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  notes: string | null;
};

type LinkRow = {
  serviceId: string;
  name: string;
  durationMinutes: number | null;
  gapMinutes: number | null;
  priceText: string;
  available: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  notes: string;
};

/** 12300 → '123,00' (pt-BR); null → '' (herdar do serviço). */
function centsToPriceText(cents: number | null): string {
  if (cents === null) return '';
  return (cents / 100).toFixed(2).replace('.', ',');
}

/** '12,34' → 1234 centavos; '' → null; inválido → ok:false.
 * Usa o parser central de lib/format (mesma regra do catálogo — o bug
 * do 100× que aceitava "99.90" como 9990 não volta). */
function parsePriceText(text: string): { ok: true; cents: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, cents: null };
  const cents = parsePriceTextToCents(trimmed);
  if (cents === null) return { ok: false };
  return { ok: true, cents };
}

function rowOf(link: ProfessionalServiceLinkView): LinkRow {
  return {
    serviceId: link.id,
    name: link.name,
    durationMinutes: link.durationMinutes,
    gapMinutes: link.gapMinutes,
    priceText: centsToPriceText(link.priceCents),
    available: link.available,
    status: link.status,
    notes: link.notes ?? '',
  };
}

/** Serializa os vínculos para o serviceLinksJson da action (null = herda). */
function serializeLinks(rows: LinkRow[]): string {
  return JSON.stringify(
    rows.map((row) => {
      const price = parsePriceText(row.priceText);
      return {
        serviceId: row.serviceId,
        durationMinutes: row.durationMinutes,
        gapMinutes: row.gapMinutes,
        priceCents: price.ok ? price.cents : null,
        available: row.available,
        status: row.status,
        notes: row.notes.trim(),
      };
    }),
  );
}

const KIND_LABEL: Record<string, string> = {
  SERVICE: 'Serviço',
  PRODUCT: 'Produto',
  BOTH: 'Serviço e produto',
};

/**
 * Cadastro/edição de profissional: dados básicos + foto/descrição,
 * contato, PROCEDIMENTOS (vínculos com o catálogo central, cada um com
 * duração/intervalo/preço próprios — Fase 12), duração padrão, intervalo
 * e observações internas. A action revalida os ids com Zod e a lib
 * descarta ids de outro tenant. Limite do plano e assinatura viram
 * mensagem de erro honesta (vinda da action).
 */
export function ProfessionalForm({
  mode,
  services,
  professional,
  onDone,
}: {
  mode: 'create' | 'edit';
  services: readonly ServiceOption[];
  professional?: {
    id: string;
    name: string;
    role: string | null;
    serviceLinks: ProfessionalServiceLinkView[];
    avatarUrl?: string | null;
    avatarType?: 'URL' | 'UPLOAD' | null;
    description?: string | null;
    phone?: string | null;
    email?: string | null;
    defaultDurationMinutes?: number | null;
    gapMinutes?: number | null;
    internalNotes?: string | null;
  };
  onDone?: (message?: string) => void;
}) {
  const action = mode === 'create' ? createProfessionalAction : updateProfessionalAction;
  const [state, formAction, isPending] = useActionState<ProfessionalActionState, FormData>(
    action,
    {},
  );
  const [links, setLinks] = useState<LinkRow[]>(() =>
    (professional?.serviceLinks ?? []).map(rowOf),
  );
  const [search, setSearch] = useState('');
  // O widget de foto trava o botão enquanto houver foto NOVA pendente
  // (link não carregado ou arquivo escolhido sem enviar).
  const [photoValid, setPhotoValid] = useState(true);
  // Telefone com DDD (10-11 dígitos) — mesma regra do agendamento público;
  // inválido NUNCA é aceito (nem aqui, nem no servidor).
  const [phone, setPhone] = useState(professional?.phone ?? '');
  const phoneError = useMemo(() => {
    const trimmed = phone.trim();
    if (trimmed === '') return null;
    return /^\d{10,11}$/.test(trimmed.replace(/\D/g, ''))
      ? null
      : 'Telefone inválido — use o DDD, ex.: (11) 99999-8888.';
  }, [phone]);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  // Sucesso fecha o formulário (create E edit) via onDone — o painel
  // desmonta, o que zera campos e vínculos; a mensagem de sucesso aparece
  // na lista. Sem risco de clique duplo: o botão desabilita no pending.
  useEffect(() => {
    if (state.ok) {
      doneRef.current?.(state.message ?? 'Profissional salvo.');
    }
  }, [state.ok, mode]);

  const linkedIds = useMemo(() => new Set(links.map((row) => row.serviceId)), [links]);
  const query = search.trim().toLowerCase();
  const catalogOptions = services.filter(
    (service) =>
      !linkedIds.has(service.id) && (!query || service.name.toLowerCase().includes(query)),
  );

  const addLink = (service: ServiceOption) => {
    setLinks((rows) => [
      ...rows,
      {
        serviceId: service.id,
        name: service.name,
        durationMinutes: null,
        gapMinutes: null,
        priceText: '',
        available: true,
        status: 'ACTIVE',
        notes: '',
      },
    ]);
    setSearch('');
  };

  const removeLink = (serviceId: string) => {
    setLinks((rows) => rows.filter((row) => row.serviceId !== serviceId));
  };

  const patchLink = (serviceId: string, patch: Partial<LinkRow>) => {
    setLinks((rows) =>
      rows.map((row) => (row.serviceId === serviceId ? { ...row, ...patch } : row)),
    );
  };

  const serviceLinksJson = serializeLinks(links);

  return (
    <form action={formAction} noValidate className="space-y-4">
      {mode === 'edit' && professional ? (
        <input type="hidden" name="professionalId" value={professional.id} />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">Nome</span>
          <input
            type="text"
            name="name"
            defaultValue={professional?.name ?? ''}
            placeholder="Ex.: Dra. Ana Souza"
            required
            maxLength={80}
            className={`${INPUT_CLASS} w-full`}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">
            Cargo (opcional)
          </span>
          <input
            type="text"
            name="role"
            defaultValue={professional?.role ?? ''}
            placeholder="Ex.: Dentista"
            maxLength={80}
            className={`${INPUT_CLASS} w-full`}
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Telefone (opcional)
            </span>
            <input
              type="text"
              name="phone"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="(11) 99999-8888"
              maxLength={30}
              inputMode="tel"
              aria-invalid={phoneError ? true : undefined}
              className={`${INPUT_CLASS} w-full ${phoneError ? 'border-destructive focus:ring-destructive/30' : ''}`}
            />
            {phoneError ? (
              <span className="mt-1 block text-[11px] text-destructive">{phoneError}</span>
            ) : null}
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              E-mail (opcional)
            </span>
            <input
              type="email"
              name="email"
              defaultValue={professional?.email ?? ''}
              placeholder="ana@clinica.com"
              maxLength={120}
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
        </div>
      </div>

      {/* Foto: link (prova real no navegador) ou upload (storage interno
          persistente). O widget escreve os hidden avatarUrl/avatarType. */}
      <ProfessionalPhotoField
        savedPhoto={
          professional?.avatarUrl
            ? {
                // Enum do banco é maiúsculo (URL/UPLOAD); o widget usa
                // minúsculo — linhas legadas sem avatarType valem 'url'.
                type: professional.avatarType === 'UPLOAD' ? 'upload' : 'url',
                url: professional.avatarUrl,
              }
            : null
        }
        onValidityChange={setPhotoValid}
      />

      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">
          Apresentação (opcional)
        </span>
        <textarea
          name="description"
          rows={2}
          maxLength={1000}
          defaultValue={professional?.description ?? ''}
          placeholder="Breve descrição mostrada na escolha do profissional."
          className={`${INPUT_CLASS} h-auto w-full resize-y py-2`}
        />
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">
            Duração padrão (min)
          </span>
          <select
            name="defaultDurationMinutes"
            defaultValue={professional?.defaultDurationMinutes ?? ''}
            className={`${INPUT_CLASS} w-full`}
          >
            <option value="">Usar a da agenda ({'30'})</option>
            {[30, 60, 90, 120, 180, 240].map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">
            Intervalo entre atendimentos (min)
          </span>
          <select
            name="gapMinutes"
            defaultValue={professional?.gapMinutes ?? ''}
            className={`${INPUT_CLASS} w-full`}
          >
            <option value="">Usar o da agenda ({'0'})</option>
            {[0, 10, 15, 30, 60].map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes === 0 ? 'Sem intervalo' : `${minutes}`}
              </option>
            ))}
          </select>
        </label>
      </div>

      <ProceduresSection
        links={links}
        services={services}
        catalogOptions={catalogOptions}
        search={search}
        onSearch={setSearch}
        onAdd={addLink}
        onRemove={removeLink}
        onPatch={patchLink}
      />

      <input type="hidden" name="serviceLinksJson" value={serviceLinksJson} />

      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">
          Observações internas (opcional)
        </span>
        <textarea
          name="internalNotes"
          rows={2}
          maxLength={1000}
          defaultValue={professional?.internalNotes ?? ''}
          placeholder="Visíveis só para a equipe — nunca para o cliente."
          className={`${INPUT_CLASS} h-auto w-full resize-y py-2`}
        />
      </label>

      {state.message ? (
        <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
      ) : null}
      {/* Nenhum erro de campo pode ficar invisível: mostra todos os campos
          reprovados pela action (não só "name"). */}
      {state.errors
        ? Object.entries(state.errors)
            .flatMap(([field, messages]) =>
              (messages ?? []).map((message) => `${field}: ${message}`),
            )
            .slice(0, 3)
            .map((message) => (
              <Banner key={message} tone="destructive">
                {message}
              </Banner>
            ))
        : null}

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={isPending || !photoValid || phoneError !== null}>
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : mode === 'create' ? (
            'Cadastrar profissional'
          ) : (
            'Salvar alterações'
          )}
        </Button>
        {mode === 'edit' && onDone ? (
          <Button type="button" variant="ghost" onClick={() => onDone()}>
            Cancelar
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/**
 * "Procedimentos que este profissional realiza": busca no catálogo central,
 * vínculo com overrides (duração/intervalo/preço/disponibilidade/status/
 * notas) e criação de serviço INLINE — o form do profissional não perde
 * nada do que já foi preenchido.
 */
function ProceduresSection({
  links,
  services,
  catalogOptions,
  search,
  onSearch,
  onAdd,
  onRemove,
  onPatch,
}: {
  links: readonly LinkRow[];
  services: readonly ServiceOption[];
  catalogOptions: readonly ServiceOption[];
  search: string;
  onSearch: (value: string) => void;
  onAdd: (service: ServiceOption) => void;
  onRemove: (serviceId: string) => void;
  onPatch: (serviceId: string, patch: Partial<LinkRow>) => void;
}) {
  return (
    <div className="space-y-3 rounded-2xl border border-border/60 bg-card/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-foreground">
            Procedimentos que este profissional realiza
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Vem do catálogo de serviços. Duração, intervalo e preço preenchidos aqui valem SÓ para
            este profissional; vazios herdam do catálogo.
          </p>
        </div>
        <QuickServiceDialog onCreated={onAdd} />
      </div>

      {links.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border/70 px-3 py-4 text-center text-xs text-muted-foreground">
          Nenhum vínculo — o profissional atende qualquer serviço do catálogo.
        </p>
      ) : (
        <ul className="space-y-2">
          {links.map((row) => {
            const catalog = services.find((service) => service.id === row.serviceId);
            return (
              <li
                key={row.serviceId}
                className="rounded-xl border border-border/60 bg-background/50 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-2 text-sm font-medium text-foreground">
                    {row.name}
                    {catalog?.kind && catalog.kind !== 'SERVICE' ? (
                      <Badge className="bg-muted text-muted-foreground">
                        {KIND_LABEL[catalog.kind]}
                      </Badge>
                    ) : null}
                    {row.status === 'INACTIVE' ? (
                      <Badge className="bg-muted text-muted-foreground">Inativo</Badge>
                    ) : null}
                  </p>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={`Remover ${row.name}`}
                    onClick={() => onRemove(row.serviceId)}
                  >
                    <X className="size-4 text-destructive" aria-hidden="true" />
                  </Button>
                </div>
                <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-muted-foreground">
                      Duração (min)
                    </span>
                    <select
                      aria-label={`Duração de ${row.name} para este profissional`}
                      value={row.durationMinutes ?? ''}
                      onChange={(event) =>
                        onPatch(row.serviceId, {
                          durationMinutes:
                            event.target.value === '' ? null : Number(event.target.value),
                        })
                      }
                      className={`${INPUT_CLASS} w-full`}
                    >
                      <option value="">Herdar do serviço</option>
                      {[30, 60, 90, 120, 180, 240].map((minutes) => (
                        <option key={minutes} value={minutes}>
                          {minutes}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-muted-foreground">
                      Intervalo (min)
                    </span>
                    <select
                      aria-label={`Intervalo após ${row.name} para este profissional`}
                      value={row.gapMinutes ?? ''}
                      onChange={(event) =>
                        onPatch(row.serviceId, {
                          gapMinutes: event.target.value === '' ? null : Number(event.target.value),
                        })
                      }
                      className={`${INPUT_CLASS} w-full`}
                    >
                      <option value="">Herdar do serviço</option>
                      {[0, 10, 15, 30, 60].map((minutes) => (
                        <option key={minutes} value={minutes}>
                          {minutes === 0 ? 'Sem intervalo' : `${minutes}`}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-muted-foreground">
                      Preço (R$)
                    </span>
                    <input
                      aria-label={`Preço de ${row.name} para este profissional`}
                      value={row.priceText}
                      inputMode="decimal"
                      placeholder="Herdar do serviço"
                      onChange={(event) =>
                        onPatch(row.serviceId, { priceText: event.target.value })
                      }
                      className={`${INPUT_CLASS} w-full`}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-muted-foreground">
                      Status
                    </span>
                    <select
                      aria-label={`Status do vínculo de ${row.name}`}
                      value={row.status}
                      onChange={(event) =>
                        onPatch(row.serviceId, {
                          status: event.target.value as 'ACTIVE' | 'INACTIVE',
                        })
                      }
                      className={`${INPUT_CLASS} w-full`}
                    >
                      <option value="ACTIVE">Ativo</option>
                      <option value="INACTIVE">Inativo</option>
                    </select>
                  </label>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={row.available}
                      onChange={(event) =>
                        onPatch(row.serviceId, { available: event.target.checked })
                      }
                    />
                    Disponível para agendamento
                  </label>
                  <input
                    aria-label={`Observações do vínculo de ${row.name}`}
                    value={row.notes}
                    maxLength={500}
                    placeholder="Observações do vínculo (internas)"
                    onChange={(event) => onPatch(row.serviceId, { notes: event.target.value })}
                    className={`${INPUT_CLASS} h-9 flex-1 min-w-48`}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div>
        <label className="block">
          <span className="mb-1 block text-[11px] font-medium text-muted-foreground">
            Adicionar do catálogo
          </span>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              value={search}
              onChange={(event) => onSearch(event.target.value)}
              placeholder="Buscar serviço ou procedimento…"
              className={`${INPUT_CLASS} w-full pl-9`}
            />
          </div>
        </label>
        {catalogOptions.length > 0 ? (
          <ul className="mt-1.5 max-h-44 space-y-1 overflow-y-auto rounded-lg border border-border/60 bg-background/50 p-1.5">
            {catalogOptions.slice(0, 20).map((service) => (
              <li key={service.id}>
                <button
                  type="button"
                  onClick={() => onAdd(service)}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-primary/10"
                >
                  <span className="truncate">{service.name}</span>
                  {service.kind && service.kind !== 'SERVICE' ? (
                    <Badge className="shrink-0 bg-muted text-muted-foreground">
                      {KIND_LABEL[service.kind]}
                    </Badge>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        ) : search.trim() ? (
          <p className="mt-1.5 text-xs text-muted-foreground">
            Nada encontrado — use “Novo serviço ou procedimento” para cadastrar.
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Criação inline de serviço/procedimento dentro do formulário — o item
 * criado volta para o form e entra direto nos vínculos (nada do que já foi
 * preenchido se perde). */
function QuickServiceDialog({ onCreated }: { onCreated: (service: ServiceOption) => void }) {
  const [state, action, isPending] = useActionState<ServiceActionState, FormData>(
    quickCreateServiceAction,
    {},
  );
  const [open, setOpen] = useState(false);
  // Preço digitado em R$ (vírgula) — convertido para CENTAVOS na hora do
  // submit (a action recebe um número inteiro, não texto pt-BR).
  const [priceText, setPriceText] = useState('');
  const consumedRef = useRef<string | null>(null);

  const priceCents = useMemo(() => {
    const parsed = parsePriceText(priceText);
    return parsed.ok && parsed.cents !== null ? String(parsed.cents) : '';
  }, [priceText]);

  useEffect(() => {
    if (state.ok && state.service && consumedRef.current !== state.service.id) {
      consumedRef.current = state.service.id;
      onCreated({
        id: state.service.id,
        name: state.service.name,
        kind: 'SERVICE',
      });
      setOpen(false);
    }
  }, [state, onCreated]);

  if (!open) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        <CirclePlus data-icon="inline-start" className="size-4" aria-hidden="true" />
        Novo serviço ou procedimento
      </Button>
    );
  }

  return (
    <div className="w-full rounded-xl border border-border/60 bg-background/60 p-3">
      <form action={action} className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium text-foreground">Novo serviço no catálogo</p>
          <Button type="button" size="icon" variant="ghost" onClick={() => setOpen(false)}>
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
        {state.message && !state.ok ? <Banner tone="destructive">{state.message}</Banner> : null}
        <input type="hidden" name="priceCents" value={priceCents} />
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block sm:col-span-2">
            <span className="mb-1 block text-[11px] font-medium text-muted-foreground">Nome</span>
            <input
              type="text"
              name="name"
              required
              minLength={2}
              maxLength={120}
              placeholder="Ex.: Limpeza"
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Categoria
            </span>
            <input
              type="text"
              name="category"
              maxLength={120}
              placeholder="Ex.: Consultas"
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-muted-foreground">Tipo</span>
            <select name="kind" defaultValue="SERVICE" className={`${INPUT_CLASS} w-full`}>
              <option value="SERVICE">Serviço agendável</option>
              <option value="BOTH">Serviço e produto</option>
              <option value="PRODUCT">Produto (não agendável)</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Preço (R$)
            </span>
            <input
              type="text"
              value={priceText}
              inputMode="decimal"
              placeholder="Sob consulta"
              onChange={(event) => setPriceText(event.target.value)}
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Duração (min)
            </span>
            <input
              type="text"
              name="durationMinutes"
              inputMode="numeric"
              placeholder="Não informada"
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
        </div>
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={isPending}>
            {isPending ? (
              <>
                <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                Criando…
              </>
            ) : (
              'Criar e vincular'
            )}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
            Cancelar
          </Button>
        </div>
      </form>
    </div>
  );
}
