import 'server-only';

import { prisma } from '@smartatende/database';

/**
 * Modal de avaliação do painel (out/2026) — estado por usuário em
 * User.preferences ({ ratingPromptDismissedAt, ratingGivenAt }), no
 * SERVIDOR: sobrevive a troca de navegador/aparelho. Cadência: aparece
 * no máximo 1x por dia; ao avaliar, nunca mais. A avaliação vira um
 * Feedback (categoria RATING + nota de satisfação) e aparece na triagem
 * do /admin/feedback como qualquer outro envio.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

type RatingPreferences = {
  ratingPromptDismissedAt?: string;
  ratingGivenAt?: string;
};

async function readPreferences(userId: string): Promise<RatingPreferences> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { preferences: true },
  });
  return (user?.preferences as RatingPreferences | null) ?? {};
}

/** Read-modify-write: preserva as demais chaves (ex.: theme). */
async function writePreferences(userId: string, patch: RatingPreferences): Promise<void> {
  const current = await readPreferences(userId);
  await prisma.user.update({
    where: { id: userId },
    data: { preferences: { ...current, ...patch } },
  });
}

/** O modal deve aparecer AGORA? Avaliou → nunca mais; dispensou → só
 * depois de 24h (a data é do servidor, não do relógio do client). */
export async function getRatingPromptStatus(userId: string): Promise<'show' | 'hidden'> {
  const preferences = await readPreferences(userId);
  if (preferences.ratingGivenAt) return 'hidden';
  if (preferences.ratingPromptDismissedAt) {
    const dismissedAt = Date.parse(preferences.ratingPromptDismissedAt);
    if (!Number.isNaN(dismissedAt) && Date.now() - dismissedAt < DAY_MS) return 'hidden';
  }
  return 'show';
}

/** "Agora não": adia o modal por 24h. */
export async function dismissRatingPrompt(userId: string): Promise<void> {
  await writePreferences(userId, { ratingPromptDismissedAt: new Date().toISOString() });
}

export type RatingSubmitResult = 'ok' | 'already_rated';

/**
 * Nota 1–5 (+ comentário opcional) → Feedback RATING + fecha o modal
 * para sempre. Idempotente: avaliação repetida não duplica o registro
 * (guarda por ratingGivenAt, checado antes do create).
 */
export async function submitRating(input: {
  userId: string;
  tenantId: string;
  rating: number;
  comment?: string | undefined;
}): Promise<RatingSubmitResult> {
  const preferences = await readPreferences(input.userId);
  if (preferences.ratingGivenAt) return 'already_rated';

  const description =
    input.comment && input.comment.trim().length > 0
      ? input.comment.trim()
      : `Avaliação de ${input.rating}/5 estrelas enviada pelo painel.`;

  await prisma.$transaction([
    prisma.feedback.create({
      data: {
        userId: input.userId,
        tenantId: input.tenantId,
        category: 'RATING',
        title: `Avaliação do painel — ${input.rating}/5`,
        description,
        priority: 'MEDIUM',
        satisfaction: input.rating,
        status: 'RECEIVED',
      },
    }),
    prisma.user.update({
      where: { id: input.userId },
      data: {
        preferences: { ...preferences, ratingGivenAt: new Date().toISOString() },
      },
    }),
  ]);

  return 'ok';
}
