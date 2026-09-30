'use client';

import { useActionState, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Badge, Button, cn } from '@smartatende/ui';
import { CalendarClock, Check, Globe, MessageCircle } from 'lucide-react';

import {
  scheduleWhatsAppCampaignAction,
  type ScheduleCampaignFormState,
} from '@/app/actions/campaigns';
import { FormMessage } from '@/components/auth/fields';
import { formatContactPhone } from '@/components/painel/labels';

/**
 * Formulário de campanha de WhatsApp (Fase 9) — uma página única:
 * contatos (badges + CSV hidden), oferta escolhida da biblioteca, texto
 * custom, template opcional (política Meta explicada), agendamento em
 * Brasília e consentimento LGPD. Submit → scheduleWhatsAppCampaignAction
 * (zod + rate limit + cota + revalidação tenant-scoped no servidor).
 */

export type CampaignFormContact = {
  id: string;
  name: string | null;
  phone: string | null;
};

export type CampaignFormOffer = {
  id: string;
  siteId: string;
  siteUrl: string;
  siteTitle: string | null;
  kind: 'PRODUCT' | 'PAGE';
  name: string;
  imageUrl: string | null;
  priceLabel: string | null;
};

const TEMPLATE_LANGUAGES = [
  { value: 'pt_BR', label: 'Português (Brasil)' },
  { value: 'en_US', label: 'English (US)' },
  { value: 'es_ES', label: 'Español (España)' },
] as const;

const MAX_CONTENT_LENGTH = 900;

/** Horários 00:00–23:30 em passos de 30 min (Brasília). */
const TIME_OPTIONS: string[] = Array.from({ length: 48 }, (_, index) => {
  const hour = Math.floor(index / 2)
    .toString()
    .padStart(2, '0');
  const minute = index % 2 === 0 ? '00' : '30';
  return `${hour}:${minute}`;
});

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export function WhatsAppCampaignForm({
  contacts,
  offers,
  windowCount,
  today,
}: {
  contacts: CampaignFormContact[];
  offers: CampaignFormOffer[];
  /** Contatos dentro da janela de 24h HOJE (sem template o envio recalcula). */
  windowCount: number;
  /** 'YYYY-MM-DD' de hoje em Brasília (min do input de data). */
  today: string;
}) {
  const router = useRouter();
  const [state, action, isPending] = useActionState<ScheduleCampaignFormState, FormData>(
    scheduleWhatsAppCampaignAction,
    {},
  );

  const [offerId, setOfferId] = useState<string>(offers[0]?.id ?? '');
  const [content, setContent] = useState('');
  const [templateName, setTemplateName] = useState('');
  const [consented, setConsented] = useState(false);

  const contactCsv = useMemo(() => contacts.map((contact) => contact.id).join(','), [contacts]);
  const selectedOffer = offers.find((offer) => offer.id === offerId) ?? null;
  const usingTemplate = templateName.trim() !== '';
  const estimatedWindow = usingTemplate ? contacts.length : windowCount;

  // Sucesso → lista de campanhas (a action já revalidou o path).
  useEffect(() => {
    if (state.ok) router.replace('/painel/campanhas');
  }, [state.ok, router]);

  return (
    <form action={action} noValidate className="space-y-5">
      <input type="hidden" name="contactIds" value={contactCsv} />
      <input type="hidden" name="offerId" value={offerId} />

      <section aria-label="Contatos" className="space-y-2">
        <h3 className="text-sm font-semibold tracking-tight">1 · Contatos</h3>
        <p className="text-xs text-muted-foreground">
          A campanha será enviada para {contacts.length}{' '}
          {contacts.length === 1 ? 'contato selecionado' : 'contatos selecionados'} em Leads.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {contacts.map((contact) => (
            <Badge key={contact.id} variant="secondary">
              {contact.name ?? formatContactPhone(contact.phone)}
              {contact.phone ? ` · ${formatContactPhone(contact.phone)}` : ' · sem WhatsApp'}
            </Badge>
          ))}
        </div>
      </section>

      <section aria-label="Oferta" className="space-y-2">
        <h3 className="text-sm font-semibold tracking-tight">2 · Oferta do dia</h3>
        {offers.length === 0 ? (
          <div className="flex flex-col items-start gap-2 rounded-xl border border-dashed border-border bg-card/40 px-4 py-6">
            <p className="text-sm text-muted-foreground">
              Nenhum site com oferta escolhida na biblioteca.
            </p>
            <Button
              variant="outline"
              render={
                <Link href="/painel/leads?aba=sites">
                  <Globe data-icon="inline-start" aria-hidden="true" />
                  Adicionar um site
                </Link>
              }
            />
          </div>
        ) : (
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="sr-only">Escolha a oferta</legend>
            {offers.map((offer) => {
              const selected = offer.id === offerId;
              return (
                <label
                  key={offer.id}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-sm outline-none transition-colors',
                    'focus-within:ring-3 focus-within:ring-ring/50',
                    selected
                      ? 'border-primary bg-primary/8'
                      : 'border-border hover:bg-sidebar-accent/60',
                  )}
                >
                  <input
                    type="radio"
                    name="offer"
                    checked={selected}
                    onChange={() => setOfferId(offer.id)}
                    className="size-4 shrink-0 accent-primary"
                  />
                  {offer.imageUrl ? (
                    <img
                      src={offer.imageUrl}
                      alt=""
                      className="size-10 shrink-0 rounded-md object-cover ring-1 ring-border"
                      onError={(event) => {
                        event.currentTarget.style.display = 'none';
                      }}
                    />
                  ) : (
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary/10 ring-1 ring-border">
                      <Globe className="size-4 text-primary" aria-hidden="true" />
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{offer.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {offer.kind === 'PRODUCT' ? 'Produto' : 'Página'} · {hostOf(offer.siteUrl)}
                    </span>
                    {offer.priceLabel ? (
                      <span className="block truncate text-xs text-primary">
                        {offer.priceLabel}
                      </span>
                    ) : null}
                  </span>
                </label>
              );
            })}
          </fieldset>
        )}
      </section>

      <section aria-label="Mensagem" className="space-y-2">
        <h3 className="text-sm font-semibold tracking-tight">3 · Mensagem</h3>
        <label htmlFor="campaign-content" className="block text-sm font-medium">
          Texto adicional
        </label>
        <textarea
          id="campaign-content"
          name="content"
          value={content}
          onChange={(event) => setContent(event.target.value.slice(0, MAX_CONTENT_LENGTH))}
          rows={4}
          placeholder="Ex.: Aproveite, só até amanhã! 🎉"
          className="w-full rounded-lg border border-input bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <p className="flex justify-between text-xs text-muted-foreground">
          <span>A oferta entra automaticamente: 🔥 título · 💰 preço · 👉 link.</span>
          <span>
            {content.length}/{MAX_CONTENT_LENGTH}
          </span>
        </p>
        {state.errors?.content ? (
          <p className="text-sm text-destructive">{state.errors.content[0]}</p>
        ) : null}
      </section>

      <section aria-label="Template da Meta" className="space-y-2">
        <h3 className="text-sm font-semibold tracking-tight">4 · Template da Meta (opcional)</h3>
        <div className="rounded-xl border border-border bg-card/40 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
          <p className="font-medium text-foreground">
            Sem template aprovado, o WhatsApp só permite:
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            <li>
              Enviar para contatos que falaram com você nas <strong>últimas 24h</strong> — os demais
              ficam &quot;fora da janela&quot; no relatório.
            </li>
            <li>
              Com um template de marketing aprovado, a campanha vai para{' '}
              <strong>todos os contatos</strong>.
            </li>
          </ul>
          <p className="mt-2">
            Para criar: Gerenciador de Negócios da Meta → Modelos de mensagem → categoria{' '}
            <em>Marketing</em> → corpo com <code>1</code> parâmetro <code>{'{{1}}'}</code> (título +
            preço + link). Use o nome exato no campo abaixo, ex.: <code>oferta_do_dia</code>.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="campaign-template-name" className="block text-sm font-medium">
              Nome do template
            </label>
            <input
              id="campaign-template-name"
              name="templateName"
              type="text"
              value={templateName}
              onChange={(event) => setTemplateName(event.target.value)}
              placeholder="oferta_do_dia"
              autoComplete="off"
              className="h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            />
            {state.errors?.templateName ? (
              <p className="text-sm text-destructive">{state.errors.templateName[0]}</p>
            ) : null}
          </div>
          <div className="space-y-1">
            <label htmlFor="campaign-template-language" className="block text-sm font-medium">
              Idioma do template
            </label>
            <select
              id="campaign-template-language"
              name="templateLanguage"
              defaultValue="pt_BR"
              className="h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {TEMPLATE_LANGUAGES.map((language) => (
                <option key={language.value} value={language.value}>
                  {language.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      <section aria-label="Agendamento" className="space-y-2">
        <h3 className="text-sm font-semibold tracking-tight">5 · Agendamento</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="campaign-schedule-date" className="block text-sm font-medium">
              Dia
            </label>
            <input
              id="campaign-schedule-date"
              name="scheduleDate"
              type="date"
              min={today}
              defaultValue={today}
              required
              className="h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            />
            {state.errors?.scheduleDate ? (
              <p className="text-sm text-destructive">{state.errors.scheduleDate[0]}</p>
            ) : null}
          </div>
          <div className="space-y-1">
            <label htmlFor="campaign-schedule-time" className="block text-sm font-medium">
              Hora <span className="text-xs text-muted-foreground">(Brasília)</span>
            </label>
            <select
              id="campaign-schedule-time"
              name="scheduleTime"
              defaultValue="09:00"
              className="h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {TIME_OPTIONS.map((time) => (
                <option key={time} value={time}>
                  {time}
                </option>
              ))}
            </select>
            {state.errors?.scheduleTime ? (
              <p className="text-sm text-destructive">{state.errors.scheduleTime[0]}</p>
            ) : null}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          O envio acontece automaticamente no horário escolhido (mínimo 5 minutos à frente).
        </p>
      </section>

      <section aria-label="Resumo" className="space-y-2">
        <h3 className="text-sm font-semibold tracking-tight">6 · Resumo</h3>
        <div className="flex flex-wrap gap-2">
          <Badge variant="secondary">{contacts.length} contatos</Badge>
          <Badge variant="secondary">
            <CalendarClock className="mr-1 size-3" aria-hidden="true" />
            Janela de 24h: {estimatedWindow} de {contacts.length}
          </Badge>
          <Badge variant={usingTemplate ? 'default' : 'outline'}>
            <MessageCircle className="mr-1 size-3" aria-hidden="true" />
            {usingTemplate ? 'com template aprovado' : 'sem template'}
          </Badge>
        </div>
        {!usingTemplate && estimatedWindow < contacts.length ? (
          <p className="text-xs text-muted-foreground">
            {contacts.length - estimatedWindow} contato(s) sem contato nas últimas 24h ficará(ão)
            &quot;fora da janela&quot; no relatório. Um template aprovado libera o envio para todos.
          </p>
        ) : null}
      </section>

      <section aria-label="Consentimento" className="space-y-2">
        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border bg-card/40 px-4 py-3 text-sm outline-none transition-colors focus-within:ring-3 focus-within:ring-ring/50">
          <input
            type="checkbox"
            name="consent"
            value="on"
            checked={consented}
            onChange={(event) => setConsented(event.target.checked)}
            className="mt-0.5 size-4 shrink-0 accent-primary"
          />
          <span className="text-muted-foreground">
            Confirmo que os contatos selecionados consentiram em receber mensagens de marketing
            (LGPD) e que a empresa é responsável por esse consentimento.
          </span>
        </label>
        {state.errors?.consent ? (
          <p className="text-sm text-destructive">{state.errors.consent[0]}</p>
        ) : null}
      </section>

      <FormMessage message={state.message} />

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={isPending || !consented || selectedOffer === null}>
          {isPending ? (
            'Agendando…'
          ) : (
            <>
              <Check data-icon="inline-start" aria-hidden="true" />
              Agendar campanha
            </>
          )}
        </Button>
        <Button
          variant="ghost"
          render={
            <Link href="/painel/campanhas" prefetch={false}>
              Cancelar
            </Link>
          }
        />
      </div>
    </form>
  );
}
