import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { listAppointments } from '@/lib/agenda/appointments';
import { APPOINTMENT_STATUS_KEYS } from '@/lib/agenda/scheduling-core';
import { getCurrentUser } from '@/lib/auth';
import { enforceFixedWindowRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit-service';

export const dynamic = 'force-dynamic';

/**
 * Lista de agendamentos do tenant com busca/filtros/ordenação/paginação
 * (tabela de agendamentos do painel). Todos os status, inclusive
 * CANCELLED (cancelamento é suave). Tenant SEMPRE da sessão — os ids dos
 * filtros também são validados pelo escopo na query da lib (anti-IDOR).
 */
const querySchema = z.object({
  search: z.string().trim().max(120).optional(),
  status: z.enum(APPOINTMENT_STATUS_KEYS).optional(),
  professionalId: z.string().uuid().optional(),
  serviceId: z.string().uuid().optional(),
  dateFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  dateTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  page: z.coerce.number().int().min(1).max(1000).optional(),
  pageSize: z.coerce.number().int().min(1).max(50).optional(),
  sort: z.enum(['dateAsc', 'dateDesc']).optional(),
});

export async function GET(request: NextRequest): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  try {
    await enforceFixedWindowRateLimit(`ratelimit:agenda-appointments:${user.tenant.id}`, 30, 60);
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
  const { search, status, professionalId, serviceId, dateFrom, dateTo, page, pageSize, sort } =
    parsed.data;

  const result = await listAppointments(
    user.tenant.id,
    {
      ...(search ? { search } : {}),
      ...(status ? { status } : {}),
      ...(professionalId ? { professionalId } : {}),
      ...(serviceId ? { serviceId } : {}),
      ...(dateFrom ? { dateFrom } : {}),
      ...(dateTo ? { dateTo } : {}),
    },
    { ...(page ? { page } : {}), ...(pageSize ? { pageSize } : {}), ...(sort ? { sort } : {}) },
  );
  return NextResponse.json(result);
}
