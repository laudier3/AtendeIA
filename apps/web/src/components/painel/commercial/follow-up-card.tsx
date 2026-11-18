// ─── Card de acompanhamentos do contato (server) ────────────────────
// Follow-ups deste contato + botão "Propor acompanhamento". A proposta da
// IA fica DRAFT até o dono aprovar — nada sai sem decisão humana.

import { Bot } from 'lucide-react';

import { listContactFollowUps } from '@/lib/commercial/follow-up-core';
import { FollowUpList, type FollowUpRowData } from './follow-up-list';
import { ProposeFollowUpButton } from './propose-follow-up-button';
import type { FollowUpKindKey, FollowUpStatusKey } from '@/components/painel/labels';

function toRow(followUp: {
  id: string;
  kind: string;
  origin: string;
  strategy: string;
  message: string;
  status: string;
  statusError: string | null;
  scheduledFor: Date | null;
  sentAt: Date | null;
  repliedAt: Date | null;
  createdAt: Date;
}): FollowUpRowData {
  return {
    id: followUp.id,
    kind: followUp.kind as FollowUpKindKey,
    origin: followUp.origin === 'MANUAL' ? 'MANUAL' : 'AI',
    strategy: followUp.strategy,
    message: followUp.message,
    status: followUp.status as FollowUpStatusKey,
    statusError: followUp.statusError,
    scheduledFor: followUp.scheduledFor,
    sentAt: followUp.sentAt,
    repliedAt: followUp.repliedAt,
    createdAt: followUp.createdAt,
  };
}

export async function FollowUpCard({
  tenantId,
  contactId,
}: {
  tenantId: string;
  contactId: string;
}) {
  const followUps = await listContactFollowUps(tenantId, contactId);

  return (
    <section
      aria-label="Acompanhamentos comerciais"
      className="rounded-2xl border border-border/60 bg-card/60 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
            <Bot className="size-4" aria-hidden="true" />
          </span>
          <div>
            <h3 className="text-sm font-semibold">Acompanhamento comercial</h3>
            <p className="text-xs text-muted-foreground">
              A IA propõe a mensagem — você aprova antes de qualquer envio.
            </p>
          </div>
        </div>
        <ProposeFollowUpButton contactId={contactId} />
      </div>
      <div className="mt-4">
        <FollowUpList followUps={followUps.map(toRow)} />
      </div>
    </section>
  );
}
