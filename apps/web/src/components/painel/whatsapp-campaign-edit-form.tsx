'use client';

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Badge, Button } from '@smartatende/ui';
import { CalendarClock, Check, MessageCircle } from 'lucide-react';

import {
  updateWhatsAppCampaignAction,
  type ScheduleCampaignFormState,
} from '@/app/actions/campaigns';
import { FormMessage } from '@/components/auth/fields';
import { EmojiPicker, useEmojiInsert } from '@/components/painel/emoji-picker';
import { LinkPreviewDetector } from '@/components/painel/link-preview-detector';
import { OfferPicker } from '@/components/painel/whatsapp-offer-picker';
import type { CampaignFormOffer } from '@/components/painel/whatsapp-campaign-form';

/**
 * Edição de campanha de WhatsApp AGENDADA: troca/remove o link (reusa o
 * OfferPicker da criação), texto, template e agendamento em Brasília.
 * Os destinatários e o consentimento não mudam — dados da criação.
 */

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

export type WhatsAppCampaignEditData = {
  campaignId: string;
  content: string;
  /** null = campanha sem link. */
  offerId: string | null;
  templateName: string | null;
  templateLanguage: string | null;
  /** 'YYYY-MM-DD' do envio em Brasília (defaults do form). */
  scheduleDate: string;
  /** 'HH:MM' do envio em Brasília. */
  scheduleTime: string;
  recipientCount: number;
};

export function WhatsAppCampaignEditForm({
  campaign,
  offers,
  today,
}: {
  campaign: WhatsAppCampaignEditData;
  offers: CampaignFormOffer[];
  /** 'YYYY-MM-DD' de hoje em Brasília (min do input de data). */
  today: string;
}) {
  const router = useRouter();
  const [state, action, isPending] = useActionState<ScheduleCampaignFormState, FormData>(
    updateWhatsAppCampaignAction.bind(null, campaign.campaignId),
    {},
  );

  const [offerId, setOfferId] = useState<string>(campaign.offerId ?? '');
  const [content, setContent] = useState(campaign.content);
  const [templateName, setTemplateName] = useState(campaign.templateName ?? '');

  const selectedOffer = offers.find((offer) => offer.id === offerId) ?? null;
  const usingTemplate = templateName.trim() !== '';
  const insertEmoji = useEmojiInsert('edit-campaign-content', content, setContent);

  // Sucesso → lista de campanhas (a action já revalidou o path).
  useEffect(() => {
    if (state.ok) router.replace('/painel/campanhas');
  }, [state.ok, router]);

  return (
    <form action={action} noValidate className="space-y-5">
      <input type="hidden" name="offerId" value={offerId} />

      <section aria-label="Link" className="space-y-2">
        <h3 className="text-sm font-semibold tracking-tight">1 · Link / oferta do dia</h3>
        <OfferPicker offers={offers} value={offerId} onChange={setOfferId} />
        {state.errors?.offerId ? (
          <p className="text-sm text-destructive">{state.errors.offerId[0]}</p>
        ) : null}
      </section>

      <section aria-label="Mensagem" className="space-y-2">
        <h3 className="text-sm font-semibold tracking-tight">2 · Mensagem</h3>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="edit-campaign-content" className="block text-sm font-medium">
            Texto adicional
          </label>
          <EmojiPicker onPick={insertEmoji} />
        </div>
        <textarea
          id="edit-campaign-content"
          name="content"
          value={content}
          onChange={(event) => setContent(event.target.value.slice(0, MAX_CONTENT_LENGTH))}
          rows={4}
          placeholder="Ex.: Aproveite, só até amanhã! 🎉"
          className="w-full rounded-lg border border-input bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <LinkPreviewDetector value={content} label="mensagem do WhatsApp" />
        <p className="flex justify-between text-xs text-muted-foreground">
          <span>
            {selectedOffer
              ? 'O link entra automaticamente: 🔥 título · 💰 preço · 👉 link.'
              : 'Sem link selecionado: a campanha envia só este texto.'}
          </span>
          <span>
            {content.length}/{MAX_CONTENT_LENGTH}
          </span>
        </p>
        {state.errors?.content ? (
          <p className="text-sm text-destructive">{state.errors.content[0]}</p>
        ) : null}
      </section>

      <section aria-label="Template da Meta" className="space-y-2">
        <h3 className="text-sm font-semibold tracking-tight">3 · Template da Meta (opcional)</h3>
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
            <label htmlFor="edit-campaign-template-name" className="block text-sm font-medium">
              Nome do template
            </label>
            <input
              id="edit-campaign-template-name"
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
            <label htmlFor="edit-campaign-template-language" className="block text-sm font-medium">
              Idioma do template
            </label>
            <select
              id="edit-campaign-template-language"
              name="templateLanguage"
              defaultValue={campaign.templateLanguage ?? 'pt_BR'}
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
        <h3 className="text-sm font-semibold tracking-tight">4 · Agendamento</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="edit-campaign-schedule-date" className="block text-sm font-medium">
              Dia
            </label>
            <input
              id="edit-campaign-schedule-date"
              name="scheduleDate"
              type="date"
              min={today}
              defaultValue={campaign.scheduleDate}
              required
              className="h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            />
            {state.errors?.scheduleDate ? (
              <p className="text-sm text-destructive">{state.errors.scheduleDate[0]}</p>
            ) : null}
          </div>
          <div className="space-y-1">
            <label htmlFor="edit-campaign-schedule-time" className="block text-sm font-medium">
              Hora <span className="text-xs text-muted-foreground">(Brasília)</span>
            </label>
            <select
              id="edit-campaign-schedule-time"
              name="scheduleTime"
              defaultValue={campaign.scheduleTime}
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
        <h3 className="text-sm font-semibold tracking-tight">5 · Resumo</h3>
        <div className="flex flex-wrap gap-2">
          <Badge variant="secondary">
            <CalendarClock className="mr-1 size-3" aria-hidden="true" />
            {campaign.recipientCount} destinatários
          </Badge>
          <Badge variant={selectedOffer ? 'default' : 'outline'}>
            {selectedOffer ? `🔗 ${selectedOffer.name}` : 'sem link (só texto)'}
          </Badge>
          <Badge variant={usingTemplate ? 'default' : 'outline'}>
            <MessageCircle className="mr-1 size-3" aria-hidden="true" />
            {usingTemplate ? 'com template aprovado' : 'sem template'}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          Destinatários e consentimento (LGPD) são da criação e não mudam aqui.
        </p>
      </section>

      <FormMessage message={state.message} />

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            'Salvando…'
          ) : (
            <>
              <Check data-icon="inline-start" aria-hidden="true" />
              Salvar alterações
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
