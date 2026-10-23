import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { getAgendaOverview } from '@/lib/agenda/appointments';
import { APPOINTMENT_STATUS_KEYS } from '@/lib/agenda/scheduling-core';
import { getCurrentUser } from '@/lib/auth';
import { enforceFixedWindowRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit-service';

export const dynamic = 'force-dynamic';

/**
 * Indicadores REAIS da visão geral da agenda — calculados no servidor com
 * o tenant da SESSÃO (anti-IDOR) e filtros opcionais por profissional,
 * serviço, status e período (máx. 62 dias). Qualquer membro do tenant.
 */
const querySchema = z.object({
  professionalId: z.string().uuid().optional(),
  serviceId: z.string().uuid().optional(),
  status: z.enum(APPOINTMENT_STATUS_KEYS).optional(),
  dateFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  dateTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

export async function GET(request: NextRequest): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  try {
    await enforceFixedWindowRateLimit(`ratelimit:agenda-overview:${user.tenant.id}`, 30, 60);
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
  const { professionalId, serviceId, status, dateFrom, dateTo } = parsed.data;
  if (dateFrom && dateTo && dateFrom > dateTo) {
    return NextResponse.json({ error: 'Período inválido.' }, { status: 400 });
  }

  const overview = await getAgendaOverview(user.tenant.id, {
    ...(professionalId ? { professionalId } : {}),
    ...(serviceId ? { serviceId } : {}),
    ...(status ? { status } : {}),
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {}),
  });
  return NextResponse.json(overview);
}
