'use client';

import { useActionState } from 'react';
import { Loader2, Mail, ShieldCheck } from 'lucide-react';

import { Badge, Button, cn } from '@smartatende/ui';
import {
  resendProfessionalInviteAction,
  revokeProfessionalAccessAction,
  saveProfessionalAccessAction,
  setProfessionalAccessEnabledAction,
  type ProfessionalAccessActionState,
} from '@/app/actions/professional-access';
import type { ProfessionalAccessView } from '@/lib/agenda/professional-access';
import { Banner } from '@/components/auth/fields';

const INPUT_CLASS =
  'h-10 w-full rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

/**
 * Gerenciamento do ACESSO de um profissional (spec de evolução §6):
 * convite por e-mail (7 dias, token hash-only) ou vínculo de conta
 * existente; flags de ação configuráveis; reenvio, ativar/desativar e
 * revogar. Toda mudança é revalidada no servidor (canManageTenant +
 * tenant da sessão) — o client nunca informa escopo.
 */
export function ProfessionalAccessPanel({
  access,
  professionalId,
  professionalName,
}: {
  access: ProfessionalAccessView | null;
  professionalId: string;
  professionalName: string;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck className="size-4 text-primary" aria-hidden="true" />
        <p className="text-xs text-muted-foreground">
          Acesso à área individual (/profissional): só a agenda de {professionalName}, nada mais.
          Permissões validadas no servidor em cada ação.
        </p>
      </div>

      {access ? <AccessStatus access={access} /> : null}
      <AccessForm access={access} professionalId={professionalId} />
      {access ? <AccessControls access={access} professionalId={professionalId} /> : null}
    </div>
  );
}

function statusBadge(access: ProfessionalAccessView) {
  if (access.status === 'ACTIVE') {
    return (
      <Badge className="bg-emerald-500/10 text-emerald-700 ring-1 ring-emerald-500/20 dark:text-emerald-400">
        Ativo
      </Badge>
    );
  }
  if (access.status === 'INVITED') {
    return (
      <Badge className="bg-amber-500/10 text-amber-700 ring-1 ring-amber-500/20 dark:text-amber-400">
        Convite pendente
      </Badge>
    );
  }
  return <Badge className="bg-muted text-muted-foreground">Desativado</Badge>;
}

function AccessStatus({ access }: { access: ProfessionalAccessView }) {
  const expires = access.inviteExpiresAt
    ? new Intl.DateTimeFormat('pt-BR', {
        dateStyle: 'short',
        timeZone: 'America/Sao_Paulo',
      }).format(access.inviteExpiresAt)
    : null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-background/40 px-3 py-2">
      {statusBadge(access)}
      <span className="text-xs text-muted-foreground">
        {access.status === 'ACTIVE'
          ? `${access.userName ?? access.email} entra com a própria conta.`
          : access.status === 'INVITED'
            ? `Convite para ${access.email}${expires ? ` — vale até ${expires}` : ''}.`
            : `Acesso de ${access.email} suspenso.`}
      </span>
      <span className="ml-auto text-[11px] text-muted-foreground">
        Status · {access.canUpdateStatus ? 'sim' : 'não'} · Notas ·{' '}
        {access.canAddNotes ? 'sim' : 'não'} · Solicitações ·{' '}
        {access.canRequestChanges ? 'sim' : 'não'}
      </span>
    </div>
  );
}

function AccessForm({
  access,
  professionalId,
}: {
  access: ProfessionalAccessView | null;
  professionalId: string;
}) {
  const [state, action, isPending] = useActionState<ProfessionalAccessActionState, FormData>(
    saveProfessionalAccessAction,
    {},
  );
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="professionalId" value={professionalId} />
      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        E-mail da conta (existente = vincula na hora; novo = convite de 7 dias)
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <Mail
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="email"
              name="email"
              defaultValue={access?.email ?? ''}
              required
              maxLength={254}
              placeholder="profissional@email.com"
              className={cn(INPUT_CLASS, 'pl-9')}
            />
          </div>
          <Button type="submit" disabled={isPending}>
            {isPending ? (
              <>
                <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                Salvando…
              </>
            ) : access ? (
              'Salvar acesso'
            ) : (
              'Convidar / Vincular'
            )}
          </Button>
        </div>
        {state.errors?.email ? (
          <span className="text-[11px] text-destructive">{state.errors.email[0]}</span>
        ) : null}
      </label>

      <fieldset className="grid gap-2 rounded-lg border border-border/60 bg-background/40 p-3 sm:grid-cols-3">
        <legend className="px-1 text-[11px] font-medium text-muted-foreground">
          Ações permitidas (default: somente consulta)
        </legend>
        <label className="flex items-center gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            name="canUpdateStatus"
            value="true"
            defaultChecked={access?.canUpdateStatus ?? false}
            className="size-4 rounded border-border accent-primary"
          />
          Marcar iniciado/concluído
        </label>
        <label className="flex items-center gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            name="canAddNotes"
            value="true"
            defaultChecked={access?.canAddNotes ?? false}
            className="size-4 rounded border-border accent-primary"
          />
          Adicionar notas autorizadas
        </label>
        <label className="flex items-center gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            name="canRequestChanges"
            value="true"
            defaultChecked={access?.canRequestChanges ?? true}
            className="size-4 rounded border-border accent-primary"
          />
          Solicitar alterações/bloqueio
        </label>
      </fieldset>

      {state.message ? (
        <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
      ) : null}
    </form>
  );
}

function AccessControls({
  access,
  professionalId,
}: {
  access: ProfessionalAccessView;
  professionalId: string;
}) {
  const [resendState, resendAction, resending] = useActionState<
    ProfessionalAccessActionState,
    FormData
  >(resendProfessionalInviteAction, {});
  const [toggleState, toggleAction, toggling] = useActionState<
    ProfessionalAccessActionState,
    FormData
  >(setProfessionalAccessEnabledAction, {});
  const [revokeState, revokeAction, revoking] = useActionState<
    ProfessionalAccessActionState,
    FormData
  >(revokeProfessionalAccessAction, {});

  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
      {access.status === 'INVITED' ? (
        <form action={resendAction} className="contents">
          <input type="hidden" name="professionalId" value={professionalId} />
          <Button type="submit" variant="outline" size="sm" disabled={resending}>
            {resending ? '…' : 'Reenviar convite'}
          </Button>
          {resendState.message ? <span className="sr-only">{resendState.message}</span> : null}
        </form>
      ) : null}

      <form action={toggleAction} className="contents">
        <input type="hidden" name="professionalId" value={professionalId} />
        <input type="hidden" name="enabled" value={access.status === 'ACTIVE' ? 'false' : 'true'} />
        <Button type="submit" variant="outline" size="sm" disabled={toggling}>
          {toggling ? '…' : access.status === 'ACTIVE' ? 'Desativar acesso' : 'Ativar acesso'}
        </Button>
        {toggleState.message ? <span className="sr-only">{toggleState.message}</span> : null}
      </form>

      <form action={revokeAction} className="contents">
        <input type="hidden" name="professionalId" value={professionalId} />
        <Button
          type="submit"
          variant="ghost"
          size="sm"
          disabled={revoking}
          className="text-destructive"
        >
          {revoking ? '…' : 'Revogar acesso'}
        </Button>
        {revokeState.message ? <span className="sr-only">{revokeState.message}</span> : null}
      </form>
    </div>
  );
}
