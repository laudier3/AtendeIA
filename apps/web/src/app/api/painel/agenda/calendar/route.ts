import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { getCalendarAppointments } from '@/lib/agenda/appointments';
import { getCurrentUser } from '@/lib/auth';
import { enforceFixedWindowRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit-service';

export const dynamic = 'force-dynamic';

/**
 * Agendamentos de um período para o calendário do painel (dia/semana/mês).
 * Inclui CANCELLED (o calendário mostra o cancelado riscado, e o detalhe
 * guarda o histórico). Tenant sempre da sessão; professionalId é validado
 * pelo escopo da query na lib (anti-IDOR).
 */
const querySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  professionalId: z.string().uuid().optional(),
});

export async function GET(request: NextRequest): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  try {
    await enforceFixedWindowRateLimit(`ratelimit:agenda-calendar:${user.tenant.id}`, 30, 60);
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    throw error;
  }

  const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Parâmetros inválidos.' }, { status: 400 });
  }
  const { from, to, professionalId } = parsed.data;
  if (from > to) {
    return NextResponse.json({ error: 'Período inválido.' }, { status: 400 });
  }

  const appointments = await getCalendarAppointments(user.tenant.id, from, to, professionalId);
  return NextResponse.json(appointments);
}
