// ─── Lista de acompanhamentos com decisões (server) ─────────────────
// Usada no card do contato (detalhe) e na aba "Acompanhamentos" da lista.
// O texto completo da mensagem preparada aparece — transparência total
// sobre o que a IA escreveu ANTES de qualquer aprovação.

import { Badge } from '@smartatende/ui';
import { Bot, Clock, UserRound } from 'lucide-react';

import {
  FOLLOWUP_ERROR_LABELS,
  FOLLOWUP_KIND_LABELS,
  FOLLOWUP_STATUS_LABELS,
  type FollowUpKindKey,
  type FollowUpStatusKey,
} from '@/components/painel/labels';
import { formatDateTime, formatRelativeTime } from '@/lib/analytics-core';
import { FollowUpDecisionButtons } from './follow-up-decision-buttons';

export type FollowUpRowData = {
  id: string;
  kind: FollowUpKindKey;
  origin: 'AI' | 'MANUAL';
  strategy: string;
  message: string;
  status: FollowUpStatusKey;
  statusError: string | null;
  scheduledFor: Date | null;
  sentAt: Date | null;
  repliedAt: Date | null;
  createdAt: Date;
};

const STATUS_BADGE: Record<FollowUpStatusKey, 'default' | 'outline' | 'secondary'> = {
  DRAFT: 'default',
  APPROVED: 'outline',
  SENDING: 'default',
  SENT: 'outline',
  REPLIED: 'default',
  CLOSED: 'secondary',
  CANCELLED: 'secondary',
  FAILED: 'default',
};

export function FollowUpList({ followUps }: { followUps: FollowUpRowData[] }) {
  if (followUps.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        Nenhum acompanhamento ainda. A IA propõe mensagens quando identifica uma oportunidade — você
        aprova antes de qualquer envio.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {followUps.map((followUp) => (
        <article key={followUp.id} className="rounded-xl border border-border/60 bg-muted/20 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={STATUS_BADGE[followUp.status]}>
              {FOLLOWUP_STATUS_LABELS[followUp.status]}
            </Badge>
            <Badge variant="secondary">{FOLLOWUP_KIND_LABELS[followUp.kind]}</Badge>
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              {followUp.origin === 'AI' ? (
                <>
                  <Bot className="size-3.5" aria-hidden="true" /> proposto pela IA
                </>
              ) : (
                <>
                  <UserRound className="size-3.5" aria-hidden="true" /> criado manualmente
                </>
              )}
            </span>
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Clock className="size-3.5" aria-hidden="true" />
              {formatRelativeTime(followUp.createdAt)}
            </span>
          </div>

          <p className="mt-2 text-xs text-muted-foreground">{followUp.strategy}</p>

          <blockquote className="mt-2 rounded-lg border border-border/60 bg-card/60 px-3 py-2 text-sm leading-relaxed">
            {followUp.message}
          </blockquote>

          {followUp.sentAt && (
            <p className="mt-2 text-xs text-muted-foreground">
              Enviado em {formatDateTime(followUp.sentAt)}
              {followUp.repliedAt
                ? ` · cliente respondeu em ${formatDateTime(followUp.repliedAt)}`
                : ''}
            </p>
          )}
          {followUp.statusError && (
            <p className="mt-2 text-xs font-medium text-destructive">
              {FOLLOWUP_ERROR_LABELS[followUp.statusError] ?? followUp.statusError}
            </p>
          )}

          <div className="mt-3">
            <FollowUpDecisionButtons followUpId={followUp.id} status={followUp.status} />
          </div>
        </article>
      ))}
    </div>
  );
}
