// ─── Captura determinística de nota (WhatsApp) ─────────────────────
// Nota "1"–"5" ISOLADA (regex ^[1-5]$) com convite PENDING já perguntado
// → grava a avaliação e agradece SEM passar pelo LLM (barato, imune a
// alucinação e idempotente pela dedupeKey). Mensagem numérica SEM convite
// pendente segue o fluxo normal — um "5" solto não é nota.

import {
  EVAL_THANKS_EDITED,
  EVAL_THANKS_RECORDED,
  findPendingRatingInvite,
  recordEvaluationAnswer,
} from '@/lib/evaluations/eval-core';

/** Extrai a nota de uma mensagem que é APENAS "1"…"5" (sem texto extra). */
export function extractRatingAnswer(body: string): number | null {
  const trimmed = body.trim();
  return /^[1-5]$/.test(trimmed) ? Number(trimmed) : null;
}

export type RatingCaptureResult = {
  rating: number;
  outcome: 'recorded' | 'edited';
  reply: string;
};

/**
 * Tenta capturar a nota da mensagem. Devolve null quando não é resposta
 * de avaliação (não é nota isolada, não há convite pendente perguntado,
 * ou a nota já estava fixada sem edição) — nesse caso o caller segue o
 * pipeline normal da mensagem.
 */
export async function captureRatingAnswer({
  tenantId,
  conversationId,
  body,
}: {
  tenantId: string;
  conversationId: string;
  body: string;
}): Promise<RatingCaptureResult | null> {
  const rating = extractRatingAnswer(body);
  if (rating === null) return null;

  const invite = await findPendingRatingInvite(tenantId, conversationId);
  if (!invite) return null;

  const outcome = await recordEvaluationAnswer({ tenantId, invite, rating });
  if (outcome === 'already-answered') return null;

  return {
    rating,
    outcome,
    reply: outcome === 'edited' ? EVAL_THANKS_EDITED : EVAL_THANKS_RECORDED,
  };
}
