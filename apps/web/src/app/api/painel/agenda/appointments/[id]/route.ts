import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { getAppointmentDetail } from '@/lib/agenda/appointments';
import {
  cancelAppointment,
  rescheduleAppointment,
  updateAppointmentStatus,
  type AppointmentStatusKey,
} from '@/lib/agenda/scheduling-core';
import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';
import { enforceFixedWindowRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit-service';

export const dynamic = 'force-dynamic';

/**
 * Detalhe + mudanças de UM agendamento (painel). Toda operação valida o
 * tenant pela SESSÃO e o agendamento pelo id+tenantId (404 cobre IDOR e
 * inexistente — o client não distingue). PATCH alterna entre transição
 * de status e remarcação pelo shape do corpo; DELETE cancela (suave).
 */

const patchSchema = z.union([
  z.object({
    action: z.literal('status'),
    status: z.enum(['PENDING', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW']),
  }),
  z.object({
    action: z.literal('reschedule'),
    newDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    newTime: z.string().regex(/^\d{2}:\d{2}$/),
  }),
]);

async function checkRateLimit(tenantId: string): Promise<Response | null> {
  try {
    await enforceFixedWindowRateLimit(`ratelimit:agenda-appointment-ops:${tenantId}`, 30, 60);
    return null;
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    throw error;
  }
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Agendamento inválido.' }, { status: 400 });
  }

  const limited = await checkRateLimit(user.tenant.id);
  if (limited) return limited;

  const detail = await getAppointmentDetail(user.tenant.id, id);
  if (detail === null) {
    return NextResponse.json({ error: 'Agendamento não encontrado.' }, { status: 404 });
  }
  return NextResponse.json(detail);
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Agendamento inválido.' }, { status: 400 });
  }

  const limited = await checkRateLimit(user.tenant.id);
  if (limited) return limited;
  if (!canManageTenant(user.tenant.role)) {
    return NextResponse.json(
      { error: 'Sem permissão para alterar agendamentos.' },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo inválido.' }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Corpo inválido.' }, { status: 400 });
  }

  if (parsed.data.action === 'status') {
    const result = await updateAppointmentStatus(
      user.tenant.id,
      id,
      parsed.data.status as AppointmentStatusKey,
      { actorSource: 'Painel', actorUserId: user.id },
    );
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 409 });
    }
    return NextResponse.json({ ok: true, changed: result.changed, status: result.status });
  }

  const result = await rescheduleAppointment(
    user.tenant.id,
    id,
    parsed.data.newDate,
    parsed.data.newTime,
    { actorSource: 'Painel', actorUserId: user.id },
  );
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 409 });
  }
  return NextResponse.json({
    ok: true,
    appointmentId: result.appointmentId,
    date: result.date,
    time: result.time,
  });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Agendamento inválido.' }, { status: 400 });
  }

  const limited = await checkRateLimit(user.tenant.id);
  if (limited) return limited;
  if (!canManageTenant(user.tenant.role)) {
    return NextResponse.json(
      { error: 'Sem permissão para alterar agendamentos.' },
      { status: 403 },
    );
  }

  const cancelled = await cancelAppointment(user.tenant.id, id, {
    actorSource: 'Painel',
    actorUserId: user.id,
  });
  if (!cancelled) {
    return NextResponse.json({ error: 'Agendamento não encontrado.' }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
