// ─── Aba "Acompanhamentos" da página de Inteligência Comercial ─────
// Todos os follow-ups do tenant: pendentes de aprovação primeiro, depois
// os demais — com decisões em 1 clique e estados honestos.

import { Bot } from 'lucide-react';

import { listTenantFollowUps } from '@/lib/commercial/follow-up-core';
import { FollowUpList, type FollowUpRowData } from './follow-up-list';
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

export async function FollowUpsSection({ tenantId }: { tenantId: string }) {
  const [pending, rest] = await Promise.all([
    listTenantFollowUps(tenantId, { status: 'DRAFT', limit: 20 }),
    listTenantFollowUps(tenantId, { limit: 50 }),
  ]);

  const pendingIds = new Set(pending.map((followUp) => followUp.id));
  const others = rest.filter((followUp) => !pendingIds.has(followUp.id)).slice(0, 30);

  return (
    <div className="space-y-6">
      <section aria-label="Aguardando aprovação">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <span className="flex size-6 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
            <Bot className="size-3.5" aria-hidden="true" />
          </span>
          Propostas da IA aguardando sua aprovação
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Nada é enviado sem o seu “Aprovar”. Mensagens respeitam a janela de 24h do WhatsApp ou
          template aprovado na Meta, opt-out e limites de frequência.
        </p>
        <div className="mt-3">
          <FollowUpList followUps={pending.map(toRow)} />
        </div>
      </section>

      {others.length > 0 && (
        <section aria-label="Histórico de acompanhamentos">
          <h3 className="text-sm font-semibold">Histórico</h3>
          <div className="mt-3">
            <FollowUpList followUps={others.map(toRow)} />
          </div>
        </section>
      )}
    </div>
  );
}
