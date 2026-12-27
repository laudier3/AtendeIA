'use client';

import { useActionState, useState } from 'react';
import { CalendarDays, CirclePlus, Loader2, Pencil } from 'lucide-react';

import { Badge, Button, cn } from '@smartatende/ui';
import { updateProfessionalAction, type ProfessionalActionState } from '@/app/actions/agenda';
import { AvailabilityForm } from '@/components/painel/availability-form';
import { ProfessionalBlocks, type BlockView } from '@/components/painel/professional-blocks';
import {
  ProfessionalForm,
  type ProfessionalServiceLinkView,
  type ServiceOption,
} from '@/components/painel/professional-form';
import { ProfessionalAvatar } from '@/components/painel/agenda/professional-avatar';
import { ProfessionalAccessPanel } from '@/components/painel/professional-access-panel';
import type { ProfessionalAccessView } from '@/lib/agenda/professional-access';

export type ProfessionalView = {
  id: string;
  name: string;
  role: string | null;
  active: boolean;
  services: ProfessionalServiceLinkView[];
  windows: { dayOfWeek: number; startMinutes: number; endMinutes: number }[];
  avatarUrl: string | null;
  avatarType: 'URL' | 'UPLOAD' | null;
  description: string | null;
  phone: string | null;
  email: string | null;
  defaultDurationMinutes: number | null;
  gapMinutes: number | null;
  internalNotes: string | null;
};

/**
 * Seção de profissionais da agenda (Feature 5): cadastro com limite do
 * plano, vínculo de serviços, grade própria (fallback geral), bloqueios
 * e ativar/desativar sem perder histórico. Tudo revalidado no servidor —
 * o client só alterna painéis e serializa formulários.
 */
export function ProfessionalsManager({
  professionals,
  services,
  blocksByProfessional,
  accessesByProfessional,
  canEdit,
}: {
  professionals: readonly ProfessionalView[];
  services: readonly ServiceOption[];
  blocksByProfessional: Record<string, readonly BlockView[]>;
  accessesByProfessional: Record<string, ProfessionalAccessView>;
  canEdit: boolean;
}) {
  const [showCreate, setShowCreate] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  // Painel aberto por profissional: 'edit' | 'grade' | 'bloqueios' | 'acesso' | null.
  const [openPanel, setOpenPanel] = useState<{ id: string; kind: string } | null>(null);

  /** Fecha o formulário; sucesso mostra a confirmação na lista. */
  const closeForm = (message?: string) => {
    setShowCreate(false);
    setOpenPanel(null);
    if (message) {
      setFlash(message);
      window.setTimeout(() => setFlash(null), 6000);
    }
  };

  const togglePanel = (id: string, kind: string) => {
    setOpenPanel((current) => (current?.id === id && current.kind === kind ? null : { id, kind }));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {professionals.length === 0
            ? 'Nenhum profissional cadastrado — a agenda segue geral, sem distinção de quem atende.'
            : 'A IA pergunta com qual profissional o cliente quer agendar e valida grade, bloqueios e serviços de cada um.'}
        </p>
        {canEdit ? (
          <Button type="button" variant="outline" onClick={() => setShowCreate((v) => !v)}>
            <CirclePlus className="size-4" data-icon="inline-start" aria-hidden="true" />
            Novo profissional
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

      {showCreate && canEdit ? (
        <div className="rounded-xl border border-border/60 bg-background/40 p-4">
          <h4 className="text-sm font-semibold tracking-tight">Cadastrar profissional</h4>
          <div className="mt-3">
            <ProfessionalForm mode="create" services={services} onDone={closeForm} />
          </div>
        </div>
      ) : null}

      {professionals.length === 0 ? null : (
        <ul className="space-y-3">
          {professionals.map((professional) => (
            <li
              key={professional.id}
              className="rounded-2xl border border-border/60 bg-card/60 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <ProfessionalAvatar
                    avatarUrl={professional.avatarUrl}
                    name={professional.name}
                    className="size-10 rounded-xl text-xs"
                  />
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      <span className="truncate">{professional.name}</span>
                      {!professional.active ? (
                        <Badge className="bg-muted text-muted-foreground">Inativo</Badge>
                      ) : null}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {professional.role ?? 'Sem cargo'}
                      {professional.services.length > 0
                        ? ` — ${professional.services.map((service) => service.name).join(', ')}`
                        : ' — atende qualquer serviço'}
                    </p>
                  </div>
                </div>

                {canEdit ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => togglePanel(professional.id, 'edit')}
                    >
                      <Pencil className="size-4" data-icon="inline-start" aria-hidden="true" />
                      Editar
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => togglePanel(professional.id, 'grade')}
                    >
                      <CalendarDays
                        className="size-4"
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                      Grade
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => togglePanel(professional.id, 'bloqueios')}
                    >
                      Bloqueios
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => togglePanel(professional.id, 'acesso')}
                    >
                      Acesso
                    </Button>
                    <ActivateToggle professional={professional} />
                  </div>
                ) : null}
              </div>

              {canEdit && openPanel?.id === professional.id && openPanel.kind === 'edit' ? (
                <div className="mt-4 border-t border-border/60 pt-4">
                  <h4 className="mb-2 text-sm font-semibold tracking-tight">
                    Editar {professional.name}
                  </h4>
                  <ProfessionalForm
                    mode="edit"
                    services={services}
                    professional={{
                      id: professional.id,
                      name: professional.name,
                      role: professional.role,
                      serviceLinks: professional.services,
                      avatarUrl: professional.avatarUrl,
                      avatarType: professional.avatarType,
                      description: professional.description,
                      phone: professional.phone,
                      email: professional.email,
                      defaultDurationMinutes: professional.defaultDurationMinutes,
                      gapMinutes: professional.gapMinutes,
                      internalNotes: professional.internalNotes,
                    }}
                    onDone={closeForm}
                  />
                </div>
              ) : null}

              {canEdit && openPanel?.id === professional.id && openPanel.kind === 'grade' ? (
                <div className="mt-4 border-t border-border/60 pt-4">
                  <h4 className="mb-2 text-sm font-semibold tracking-tight">
                    Grade de {professional.name}
                  </h4>
                  <p className="mb-3 text-xs text-muted-foreground">
                    Sem janelas próprias, vale a grade geral da empresa. A grade daqui substitui a
                    geral apenas para {professional.name}.
                  </p>
                  <AvailabilityForm
                    initial={professional.windows}
                    professionalId={professional.id}
                  />
                </div>
              ) : null}

              {canEdit && openPanel?.id === professional.id && openPanel.kind === 'bloqueios' ? (
                <div className="mt-4 border-t border-border/60 pt-4">
                  <h4 className="mb-2 text-sm font-semibold tracking-tight">
                    Bloqueios de {professional.name}
                  </h4>
                  <ProfessionalBlocks
                    professionalId={professional.id}
                    blocks={blocksByProfessional[professional.id] ?? []}
                  />
                </div>
              ) : null}

              {canEdit && openPanel?.id === professional.id && openPanel.kind === 'acesso' ? (
                <div className="mt-4 border-t border-border/60 pt-4">
                  <h4 className="mb-2 text-sm font-semibold tracking-tight">
                    Acesso de {professional.name}
                  </h4>
                  <ProfessionalAccessPanel
                    access={accessesByProfessional[professional.id] ?? null}
                    professionalId={professional.id}
                    professionalName={professional.name}
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Ativar/desativar (histórico preservado; o limite do plano vale também
 * na reativação — mensagem honesta da action no banner). */
function ActivateToggle({ professional }: { professional: ProfessionalView }) {
  const [state, action, isPending] = useActionState<ProfessionalActionState, FormData>(
    updateProfessionalAction,
    {},
  );

  return (
    <div>
      <form action={action}>
        <input type="hidden" name="professionalId" value={professional.id} />
        <input type="hidden" name="active" value={professional.active ? 'false' : 'true'} />
        <Button
          type="submit"
          variant={professional.active ? 'outline' : 'default'}
          size="sm"
          disabled={isPending}
          className={cn(!professional.active && 'bg-emerald-600 text-white hover:bg-emerald-700')}
        >
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : professional.active ? (
            'Desativar'
          ) : (
            'Ativar'
          )}
        </Button>
      </form>
      {state.message && !state.ok ? (
        <p className="mt-1 max-w-56 text-xs text-destructive">{state.message}</p>
      ) : null}
    </div>
  );
}
