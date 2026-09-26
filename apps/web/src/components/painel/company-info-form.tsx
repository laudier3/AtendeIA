'use client';

import { useActionState, useState, type FormEvent } from 'react';
import { CirclePlus, Loader2, Trash2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { saveCompanyInfoAction, type CompanyInfoState } from '@/app/actions/company';
import { Banner } from '@/components/auth/fields';
import type { CompanyInfoInput } from '@/lib/ai/company-info-core';

/** Linha de serviço em edição — preço/duração ficam como TEXTO e só
 * viram centavos/minutos na serialização (parse validado no submit). */
type ServiceRow = {
  name: string;
  description: string;
  priceText: string;
  durationText: string;
};

/** 12300 → '123,00' (pt-BR); null → '' (sob consulta). */
function centsToPriceText(cents: number | null): string {
  if (cents === null) return '';
  return (cents / 100).toFixed(2).replace('.', ',');
}

/** '12,34' → 1234 centavos; '' → null (sob consulta); inválido → ok:false. */
function parsePriceText(text: string): { ok: true; cents: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, cents: null };
  const normalized = trimmed.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return { ok: false };
  const value = Number(normalized);
  if (!Number.isFinite(value) || value > 100000) return { ok: false };
  return { ok: true, cents: Math.round(value * 100) };
}

/** '30' → 30; '' → null; fora de 1–1440 → ok:false. */
function parseDurationText(text: string): { ok: true; minutes: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, minutes: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  const value = Number(trimmed);
  if (value < 1 || value > 1440) return { ok: false };
  return { ok: true, minutes: value };
}

function rowOf(input: CompanyInfoInput['services'][number]): ServiceRow {
  return {
    name: input.name,
    description: input.description ?? '',
    priceText: centsToPriceText(input.priceCents ?? null),
    durationText:
      input.durationMinutes !== null && input.durationMinutes !== undefined
        ? String(input.durationMinutes)
        : '',
  };
}

/** Serializa as linhas para o servicesJson da action (só as com nome). */
function serializeServices(rows: ServiceRow[]): string {
  return JSON.stringify(
    rows
      .filter((row) => row.name.trim().length > 0)
      .map((row) => {
        const price = parsePriceText(row.priceText);
        const duration = parseDurationText(row.durationText);
        return {
          name: row.name.trim(),
          description: row.description.trim(),
          priceCents: price.ok ? price.cents : null,
          durationMinutes: duration.ok ? duration.minutes : null,
        };
      }),
  );
}

const TEXTAREA_CLASS =
  'w-full resize-y rounded-lg border border-border bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30';
const INPUT_CLASS =
  'h-10 w-full rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30';

/**
 * Formulário "dados da empresa" da IA (Fase 9): 5 campos institucionais
 * + lista dinâmica de serviços (serializada em servicesJson). O preço é
 * digitado em R$ (vírgula) e convertido para CENTAVOS só na serialização;
 * vazio = "sob consulta". Erros de serviços são validados no submit E no
 * servidor (Zod na action). Trechos longos são truncados pela IA em 500
 * caracteres — aviso honesto no formulário.
 */
export function CompanyInfoForm({ initial }: { initial: CompanyInfoInput }) {
  const [state, action, isPending] = useActionState<CompanyInfoState, FormData>(
    saveCompanyInfoAction,
    {},
  );
  const [services, setServices] = useState<ServiceRow[]>(initial.services.map(rowOf));
  const [clientError, setClientError] = useState<string | null>(null);

  const addService = () => {
    setServices((rows) => [
      ...rows,
      { name: '', description: '', priceText: '', durationText: '' },
    ]);
  };

  const removeService = (index: number) => {
    setServices((rows) => rows.filter((_, i) => i !== index));
  };

  const updateService = (index: number, patch: Partial<ServiceRow>) => {
    setServices((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const invalidPrice = services.some((row) => !parsePriceText(row.priceText).ok);
    const invalidDuration = services.some((row) => !parseDurationText(row.durationText).ok);
    const shortName = services.some((row) => {
      const length = row.name.trim().length;
      return length > 0 && length < 2;
    });
    if (invalidPrice || invalidDuration || shortName) {
      event.preventDefault();
      setClientError(
        'Revise os serviços: nome com 2 a 120 caracteres, preço válido (ex.: 120,00) e duração em minutos (1–1440).',
      );
      return;
    }
    setClientError(null);
  }

  // Serviços com nome preenchido viram o JSON validado pela action.
  const servicesJson = serializeServices(services);

  return (
    <form action={action} onSubmit={handleSubmit} noValidate className="space-y-6">
      <input type="hidden" name="servicesJson" value={servicesJson} />

      {state.message ? (
        <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
      ) : null}
      {state.errors?.servicesJson?.[0] ? (
        <Banner tone="destructive">{state.errors.servicesJson[0]}</Banner>
      ) : null}
      {clientError ? <Banner tone="destructive">{clientError}</Banner> : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <label className="lg:col-span-2">
          <span className="mb-1.5 block text-sm font-medium text-foreground">Sobre a empresa</span>
          <textarea
            name="about"
            defaultValue={initial.about}
            rows={4}
            maxLength={2000}
            placeholder="História, diferenciais, o que a empresa faz…"
            className={TEXTAREA_CLASS}
          />
        </label>

        <label>
          <span className="mb-1.5 block text-sm font-medium text-foreground">Endereço</span>
          <textarea
            name="address"
            defaultValue={initial.address}
            rows={2}
            maxLength={300}
            placeholder="Rua, número, bairro, cidade…"
            className={TEXTAREA_CLASS}
          />
        </label>

        <label>
          <span className="mb-1.5 block text-sm font-medium text-foreground">Contato</span>
          <textarea
            name="contact"
            defaultValue={initial.contact}
            rows={2}
            maxLength={300}
            placeholder="Telefone, e-mail, redes sociais…"
            className={TEXTAREA_CLASS}
          />
        </label>

        <label>
          <span className="mb-1.5 block text-sm font-medium text-foreground">
            Horário de atendimento
          </span>
          <textarea
            name="workingHours"
            defaultValue={initial.workingHours}
            rows={2}
            maxLength={300}
            placeholder="Segunda a sexta, 8h às 18h…"
            className={TEXTAREA_CLASS}
          />
        </label>

        <label>
          <span className="mb-1.5 block text-sm font-medium text-foreground">
            Formas de pagamento
          </span>
          <textarea
            name="paymentMethods"
            defaultValue={initial.paymentMethods}
            rows={2}
            maxLength={500}
            placeholder="Pix, cartão, dinheiro, parcelamento…"
            className={TEXTAREA_CLASS}
          />
        </label>
      </div>

      <div className="space-y-3 rounded-2xl border border-border/60 bg-card/40 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium text-foreground">Serviços</p>
          <Button type="button" variant="outline" size="sm" onClick={addService}>
            <CirclePlus data-icon="inline-start" className="size-4" aria-hidden="true" />
            Adicionar serviço
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Nomeie os serviços e deixe preço/duração vazios quando quiser informar “sob consulta”.
        </p>

        {services.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">
            Nenhum serviço cadastrado ainda.
          </p>
        ) : (
          <ul className="space-y-2">
            {services.map((row, index) => (
              <li
                key={index}
                className="grid gap-2 rounded-xl border border-border/60 p-3 sm:grid-cols-[1fr_1fr_8rem_6rem_auto]"
              >
                <input
                  aria-label={`Nome do serviço ${index + 1}`}
                  value={row.name}
                  maxLength={120}
                  placeholder="Nome (ex.: Limpeza)"
                  onChange={(event) => updateService(index, { name: event.target.value })}
                  className={INPUT_CLASS}
                />
                <input
                  aria-label={`Descrição do serviço ${index + 1}`}
                  value={row.description}
                  maxLength={500}
                  placeholder="Descrição breve"
                  onChange={(event) => updateService(index, { description: event.target.value })}
                  className={INPUT_CLASS}
                />
                <input
                  aria-label={`Preço em reais do serviço ${index + 1}`}
                  value={row.priceText}
                  inputMode="decimal"
                  placeholder="R$ 120,00"
                  onChange={(event) => updateService(index, { priceText: event.target.value })}
                  className={INPUT_CLASS}
                />
                <input
                  aria-label={`Duração em minutos do serviço ${index + 1}`}
                  value={row.durationText}
                  inputMode="numeric"
                  placeholder="30 min"
                  onChange={(event) => updateService(index, { durationText: event.target.value })}
                  className={INPUT_CLASS}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  aria-label={`Remover serviço ${index + 1}`}
                  onClick={() => removeService(index)}
                >
                  <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        A IA resume trechos longos (limite de 500 caracteres por informação) — escreva de forma
        objetiva para o melhor atendimento.
      </p>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : (
            'Salvar dados da empresa'
          )}
        </Button>
      </div>
    </form>
  );
}
