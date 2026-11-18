// ─── Linha do tempo 360° do contato (server) ────────────────────────
// Mensagens + agendamentos + pagamentos + follow-ups + qualificações em
// ordem cronológica — a visão completa do relacionamento comercial.

import { CalendarDays, CircleDollarSign, MessageCircle, History, Gauge } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import { getContactTimeline, type TimelineItem } from '@/lib/commercial/stats';
import { formatDateTime } from '@/lib/analytics-core';
import { formatPrice } from '@/lib/format';
import {
  COMMERCIAL_TEMPERATURE_LABELS,
  type CommercialTemperatureKey,
} from '@/components/painel/labels';

function IconFor({ item }: { item: TimelineItem }): { icon: LucideIcon; label: string } {
  switch (item.kind) {
    case 'message':
      return {
        icon: MessageCircle,
        label: item.direction === 'INBOUND' ? 'Mensagem do cliente' : 'Mensagem enviada',
      };
    case 'appointment':
      return { icon: CalendarDays, label: 'Agendamento' };
    case 'payment':
      return { icon: CircleDollarSign, label: 'Pagamento' };
    case 'followup':
      return { icon: History, label: 'Acompanhamento' };
    case 'qualification':
      return { icon: Gauge, label: 'Qualificação' };
  }
}

function ItemBody({ item }: { item: TimelineItem }) {
  switch (item.kind) {
    case 'message':
      return <p className="line-clamp-2 text-sm">{item.body}</p>;
    case 'appointment': {
      const hours = String(Math.floor(item.startMinutes / 60)).padStart(2, '0');
      const minutes = String(item.startMinutes % 60).padStart(2, '0');
      return (
        <p className="text-sm">
          {item.serviceName ?? 'Serviço'} — {item.date} às {hours}:{minutes} ({item.status})
        </p>
      );
    }
    case 'payment':
      return (
        <p className="text-sm">
          {formatPrice(item.amountCents)} ({item.status === 'PAID' ? 'pago' : 'reembolsado'})
        </p>
      );
    case 'followup':
      return <p className="text-sm">{item.strategy}</p>;
    case 'qualification':
      return (
        <p className="text-sm">
          {COMMERCIAL_TEMPERATURE_LABELS[item.temperature as CommercialTemperatureKey]} · score{' '}
          {item.score}/100 — {item.justification}
        </p>
      );
  }
}

export async function ContactTimeline({
  tenantId,
  contactId,
}: {
  tenantId: string;
  contactId: string;
}) {
  const items = await getContactTimeline(tenantId, contactId, 30);

  if (items.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        Nenhuma atividade registrada para este contato ainda.
      </p>
    );
  }

  return (
    <ol className="relative space-y-4 border-l border-border/60 pl-4">
      {items.map((item, index) => {
        const { icon: Icon, label } = IconFor({ item });
        return (
          <li key={`${item.kind}-${item.id}`} className="relative">
            <span className="absolute -left-[23px] top-1 flex size-4 items-center justify-center rounded-full bg-background ring-1 ring-border/60">
              <Icon className="size-3 text-muted-foreground" aria-hidden="true" />
            </span>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <p className="text-xs font-semibold">{label}</p>
              <p className="text-xs text-muted-foreground">{formatDateTime(item.at)}</p>
            </div>
            <div className="mt-0.5 text-muted-foreground">
              <ItemBody item={item} />
            </div>
            {index < items.length - 1 ? null : null}
          </li>
        );
      })}
    </ol>
  );
}
