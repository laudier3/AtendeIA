import { NextResponse } from 'next/server';
import { ratingPromptSchema } from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import { dismissRatingPrompt, submitRating } from '@/lib/rating/rating-core';
import { FixedWindowRateLimitError, enforceFixedWindowRateLimit } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * Modal de avaliação do painel (out/2026) — sem sessão → 401; anti-abuso:
 * janela fixa por usuário no Redis (mesmo mecanismo do chat de suporte);
 * zod no schema. "dismiss" adia o modal por 24h; "submit" (nota 1–5 +
 * comentário opcional) grava um Feedback RATING vinculado ao usuário +
 * tenant da SESSÃO (o client nunca informa identidade/escopo) e fecha o
 * modal para sempre. Idempotente: reenviar a nota não duplica o registro.
 */

const RATING_LIMIT = 5; // requisições por janela, por usuário
const RATING_WINDOW_SECONDS = 60 * 60; // 1 hora

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
  }

  try {
    await enforceFixedWindowRateLimit(`rating:${user.id}`, RATING_LIMIT, RATING_WINDOW_SECONDS);
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    throw error;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  const parsed = ratingPromptSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' },
      { status: 400 },
    );
  }

  try {
    if (parsed.data.action === 'dismiss') {
      await dismissRatingPrompt(user.id);
      return NextResponse.json({ message: 'Avaliação adiada.' });
    }
    const result = await submitRating({
      userId: user.id,
      tenantId: user.tenant.id,
      rating: parsed.data.rating,
      comment: parsed.data.comment,
    });
    return NextResponse.json(
      result === 'ok'
        ? { message: 'Avaliação enviada. Obrigado!' }
        : { message: 'Avaliação já enviada anteriormente.' },
    );
  } catch (error) {
    console.error('[rating] falha ao processar avaliação:', error);
    return NextResponse.json(
      { error: 'Não foi possível enviar a avaliação. Tente novamente em instantes.' },
      { status: 500 },
    );
  }
}
