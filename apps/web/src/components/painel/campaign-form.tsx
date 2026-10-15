'use client';

import { useActionState, useMemo, useState, type ReactNode } from 'react';
import { Button, cn } from '@smartatende/ui';

import { sendCampaignAction, type CampaignFormState } from '@/app/actions/campaigns';
import { FormMessage, TextField } from '@/components/auth/fields';
import { EmojiPicker, useEmojiInsert } from '@/components/painel/emoji-picker';
import { LinkPreviewDetector } from '@/components/painel/link-preview-detector';
import { OfferPicker } from '@/components/painel/whatsapp-offer-picker';
import type { CampaignFormOffer } from '@/components/painel/whatsapp-campaign-form';

/**
 * Formulário de campanha (Fase 8, spec §35): assunto + conteúdo puro
 * (o template escapa HTML) + link opcional da biblioteca de sites +
 * destinatários digitados + checkbox de consentimento LGPD obrigatório
 * (§12). O envio acontece na Server Action com rate limit (5/hora) e
 * limite mensal do plano; aqui o botão também desabilita quando a cota
 * mensal já foi consumida.
 */

const TEXTAREA_CLASS = cn(
  'w-full rounded-lg border border-input bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground',
  'focus:border-primary/50 focus:ring-2 focus:ring-primary/20',
);

function TextAreaField({
  id,
  label,
  name,
  placeholder,
  rows,
  errors,
  value,
  onChange,
  trailing,
}: {
  id: string;
  label: string;
  name: string;
  placeholder?: string;
  rows?: number;
  errors?: string[] | undefined;
  /** Controlado (necessário para o seletor de emojis inserir). */
  value?: string;
  onChange?: (value: string) => void;
  trailing?: ReactNode;
}) {
  const invalid = errors && errors.length > 0;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium text-foreground">
          {label}
        </label>
        {trailing ?? null}
      </div>
      <textarea
        id={id}
        name={name}
        rows={rows}
        placeholder={placeholder}
        value={value}
        onChange={onChange ? (event) => onChange(event.target.value) : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        className={cn(TEXTAREA_CLASS, invalid && 'border-destructive/60')}
      />
      {invalid ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {errors[0]}
        </p>
      ) : null}
    </div>
  );
}

export function CampaignForm({
  sentThisMonth,
  monthlyLimit,
  offers,
}: {
  sentThisMonth: number;
  monthlyLimit: number;
  offers: CampaignFormOffer[];
}) {
  const [state, action, isPending] = useActionState<CampaignFormState, FormData>(
    sendCampaignAction,
    {},
  );

  const preferredId = useMemo(
    () => offers.find((offer) => offer.isChosen)?.id ?? offers[0]?.id ?? '',
    [offers],
  );
  const [offerId, setOfferId] = useState<string>(preferredId);
  const [subject, setSubject] = useState('');
  const [content, setContent] = useState('');

  const insertSubjectEmoji = useEmojiInsert('subject', subject, setSubject);
  const insertContentEmoji = useEmojiInsert('content', content, setContent);

  const reachedLimit = sentThisMonth >= monthlyLimit;

  return (
    <form action={action} className="space-y-4 rounded-2xl border border-border/60 bg-card/60 p-5">
      <input type="hidden" name="offerId" value={offerId} />

      <TextField
        id="subject"
        label="Assunto"
        name="subject"
        placeholder="Novidade da semana"
        autoComplete="off"
        value={subject}
        onChange={setSubject}
        trailing={<EmojiPicker onPick={insertSubjectEmoji} />}
        errors={state.errors?.subject}
      />

      <TextAreaField
        id="content"
        label="Conteúdo"
        name="content"
        placeholder="Escreva a mensagem da campanha…"
        rows={6}
        value={content}
        onChange={setContent}
        trailing={<EmojiPicker onPick={insertContentEmoji} />}
        errors={state.errors?.content}
      />
      <LinkPreviewDetector value={content} label="conteúdo do e-mail" />

      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-foreground">
          Link da biblioteca <span className="font-normal text-muted-foreground">(opcional)</span>
        </span>
        <OfferPicker offers={offers} value={offerId} onChange={setOfferId} />
      </div>

      <TextAreaField
        id="recipients"
        label="Destinatários"
        name="recipients"
        placeholder={
          'Um e-mail por linha, separado por vírgula ou ponto-e-vírgula.\nEx.: maria@exemplo.com, joao@exemplo.com'
        }
        rows={4}
        errors={state.errors?.recipients}
      />

      <div className="flex flex-col gap-1.5">
        <label className="flex items-start gap-2.5 text-sm text-muted-foreground">
          <input
            type="checkbox"
            name="consent"
            value="on"
            aria-invalid={state.errors?.consent ? true : undefined}
            className="mt-0.5 size-4 shrink-0 accent-primary"
          />
          <span>
            Confirmo que os destinatários consentiram em receber este tipo de e-mail (LGPD).
          </span>
        </label>
        {state.errors?.consent?.[0] ? (
          <p className="text-xs text-destructive">{state.errors.consent[0]}</p>
        ) : null}
      </div>

      <FormMessage message={state.message} {...(state.ok ? { ok: state.ok } : {})} />

      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {reachedLimit
            ? `Limite mensal atingido: ${monthlyLimit} campanha(s) por mês neste plano.`
            : `${sentThisMonth} de ${monthlyLimit} campanha(s) enviadas este mês.`}
        </p>
        <Button type="submit" disabled={isPending || reachedLimit}>
          {isPending ? 'Enviando…' : 'Enviar campanha'}
        </Button>
      </div>
    </form>
  );
}
