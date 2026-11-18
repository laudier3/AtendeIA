// ─── Card de qualificação comercial (server) ────────────────────────
// Última qualificação do contato: temperatura, score, sinais, evidências
// (trechos REAIS das mensagens) e justificativa. Vazio = estado honesto.

import { Badge } from '@smartatende/ui';
import { Flame, Quote, Target } from 'lucide-react';

import {
  COMMERCIAL_TEMPERATURE_LABELS,
  type CommercialTemperatureKey,
} from '@/components/painel/labels';
import { getLatestQualification } from '@/lib/commercial/qualification';
import { QualifyContactButton } from './qualify-contact-button';

const TEMPERATURE_BADGE: Record<CommercialTemperatureKey, 'default' | 'outline' | 'secondary'> = {
  HOT: 'default',
  WARM: 'outline',
  COLD: 'secondary',
};

export async function QualificationCard({
  tenantId,
  contactId,
}: {
  tenantId: string;
  contactId: string;
}) {
  const qualification = await getLatestQualification(tenantId, contactId);

  return (
    <section
      aria-label="Qualificação comercial"
      className="rounded-2xl border border-border/60 bg-card/60 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
            <Flame className="size-4" aria-hidden="true" />
          </span>
          <div>
            <h3 className="text-sm font-semibold">Qualificação comercial</h3>
            <p className="text-xs text-muted-foreground">
              Temperatura, score e sinais calculados das conversas reais.
            </p>
          </div>
        </div>
        <QualifyContactButton contactId={contactId} />
      </div>

      {!qualification ? (
        <div className="mt-4 rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
          Ainda não qualificado. Clique em “Qualificar agora” — a análise usa as mensagens reais
          deste contato (nunca suposições).
        </div>
      ) : (
        <div className="mt-4 space-y-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={TEMPERATURE_BADGE[qualification.temperature]}>
              {COMMERCIAL_TEMPERATURE_LABELS[qualification.temperature]}
            </Badge>
            <span className="text-xs text-muted-foreground">
              Score {qualification.score}/100
              {qualification.probability !== null
                ? ` · probabilidade estimada ${Math.round(qualification.probability * 100)}%`
                : ' · sem dados suficientes para estimar probabilidade'}
            </span>
            <span className="text-xs text-muted-foreground">
              · {qualification.source === 'AI' ? 'análise da IA' : 'regras automáticas'}
            </span>
          </div>

          <p className="leading-relaxed">{qualification.justification}</p>

          {qualification.signals.intent && (
            <div>
              <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <Target className="size-3.5" aria-hidden="true" />
                Intenção identificada
              </h4>
              <p className="mt-1 leading-relaxed">{qualification.signals.intent}</p>
            </div>
          )}

          {qualification.signals.interests.length > 0 && (
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Interesses
              </h4>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {qualification.signals.interests.map((interest) => (
                  <Badge key={interest} variant="outline">
                    {interest}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {qualification.signals.objections.length > 0 && (
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Dúvidas e objeções
              </h4>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {qualification.signals.objections.map((objection) => (
                  <Badge key={objection} variant="secondary">
                    {objection}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {qualification.evidence.length > 0 && (
            <div>
              <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <Quote className="size-3.5" aria-hidden="true" />
                Evidências (trechos reais das mensagens)
              </h4>
              <ul className="mt-1.5 space-y-1.5">
                {qualification.evidence.map((evidence, index) => (
                  <li
                    key={`${evidence.messageId}-${index}`}
                    className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs italic"
                  >
                    “{evidence.quote}”
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
