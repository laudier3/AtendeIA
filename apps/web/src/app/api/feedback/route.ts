import { NextResponse } from 'next/server';
import { feedbackCreateSchema } from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import { createFeedback } from '@/lib/feedback/feedback-core';
import { FixedWindowRateLimitError, enforceFixedWindowRateLimit } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * Envio de feedback do usuário do PAINEL sobre o produto (out/2026) —
 * sem sessão → 401; o registro nasce vinculado ao usuário + tenant da
 * sessão (o client nunca informa identidade/escopo). Anti-abuso: janela
 * fixa por usuário no Redis (mesmo mecanismo do chat de suporte) +
 * validação zod com sanitização de caracteres de controle no schema.
 * XSS: os textos são renderizados pelo React (escapados por padrão) —
 * nunca inseridos via dangerouslySetInnerHTML.
 */

const FEEDBACK_LIMIT = 5; // envios por janela, por usuário
const FEEDBACK_WINDOW_SECONDS = 60 * 60; // 1 hora

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
  }

  try {
    await enforceFixedWindowRateLimit(
      `feedback:${user.id}`,
      FEEDBACK_LIMIT,
      FEEDBACK_WINDOW_SECONDS,
    );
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
  const parsed = feedbackCreateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' },
      { status: 400 },
    );
  }

  try {
    const feedback = await createFeedback({
      userId: user.id,
      tenantId: user.tenant.id,
      category: parsed.data.category,
      title: parsed.data.title,
      description: parsed.data.description,
      priority: parsed.data.priority,
      satisfaction: parsed.data.satisfaction,
      sourcePage: parsed.data.sourcePage,
    });
    return NextResponse.json(
      { id: feedback.id, message: 'Feedback enviado. Obrigado por ajudar a melhorar o produto!' },
      { status: 201 },
    );
  } catch (error) {
    console.error('[feedback] falha ao criar feedback:', error);
    return NextResponse.json(
      { error: 'Não foi possível enviar o feedback. Tente novamente em instantes.' },
      { status: 500 },
    );
  }
}
