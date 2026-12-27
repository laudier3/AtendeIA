import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@smartatende/database';
import { dateOnlySchema, uuidSchema } from '@smartatende/validation';

import {
  explainNoSlots,
  getAvailableSlots,
  getAvailableSlotsWithProfessionals,
} from '@/lib/agenda/scheduling-core';
import { getCurrentUser } from '@/lib/auth';
import { enforceFixedWindowRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit-service';

export const dynamic = 'force-dynamic';

/**
 * Horários livres de uma data com QUEM atende em cada um — alimenta o
 * formulário de agendamento manual (vínculo hora→funcionário). Sessão
 * validada ANTES de qualquer query; tenant sempre da sessão (anti-IDOR).
 * Qualquer membro do tenant pode consultar (agendamento é operacional);
 * rate limit por tenant protege o endpoint do polling do formulário.
 */
const querySchema = z.object({
  date: dateOnlySchema,
  serviceId: uuidSchema.optional(),
  professionalId: uuidSchema.optional(),
});

export async function GET(request: NextRequest): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  try {
    await enforceFixedWindowRateLimit(`ratelimit:agenda-slots:${user.tenant.id}`, 30, 60);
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
  const { date, serviceId, professionalId } = parsed.data;

  // Anti-IDOR: serviço/profissional informados têm que ser do tenant.
  if (serviceId) {
    const service = await prisma.service.findFirst({
      where: { id: serviceId, tenantId: user.tenant.id },
      select: { id: true },
    });
    if (!service) return NextResponse.json({ error: 'Serviço inválido.' }, { status: 400 });
  }
  if (professionalId) {
    const professional = await prisma.professional.findFirst({
      where: { id: professionalId, tenantId: user.tenant.id, active: true },
      select: { id: true, name: true },
    });
    if (!professional) {
      return NextResponse.json({ error: 'Profissional inválido.' }, { status: 400 });
    }
    const slots = await getAvailableSlots(user.tenant.id, date, { professionalId });
    const reasons =
      slots.length === 0 ? await explainNoSlots(user.tenant.id, date, { professionalId }) : [];
    return NextResponse.json({
      date,
      slots: slots.map((time) => ({
        time,
        professionals: [{ id: professional.id, name: professional.name }],
      })),
      reasons,
    });
  }

  const slots = await getAvailableSlotsWithProfessionals(user.tenant.id, date, {
    ...(serviceId ? { serviceId } : {}),
  });
  // "Nenhum horário" sempre explica o motivo (painel mostra na hora).
  const reasons =
    slots.length === 0
      ? await explainNoSlots(user.tenant.id, date, {
          ...(serviceId ? { serviceId } : {}),
          ...(professionalId ? { professionalId } : {}),
        })
      : [];
  return NextResponse.json({ date, slots, reasons });
}
