import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { dateOnlySchema } from '@smartatende/validation';
import {
  clientCancelAppointment,
  clientRescheduleAppointment,
  getClientAppointment,
} from '@/lib/agenda/client-booking';
import { enforceFixedWindowRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit-service';
import { getClientIp } from '@/lib/client-ip';

export const dynamic = 'force-dynamic';

/**
 * Link "meu agendamento" (/agendar/[slug]/meu/[token]): o CLIENTE vê o
 * agendamento, remarca e cancela SOZINHO. O token é aleatório (32 hex) e
 * o conteúdo exposto é só o que o cliente já sabe. Rate limit por IP.
 */

const timeSchema = z.string().regex(/^\d{2}:\d{2}$/, 'Horário inválido.');

const tokenSchema = z.string().regex(/^[0-9a-f]{32}$/, 'Link inválido.');

async function rateLimitIp(
  request: NextRequest,
  key: string,
  limit: number,
  windowSeconds: number,
) {
  const ip = await getClientIp();
  await enforceFixedWindowRateLimit(`ratelimit:meu-agendamento:${key}:${ip}`, limit, windowSeconds);
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const { token } = await params;
  const parsed = tokenSchema.safeParse(token);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Link inválido.' }, { status: 404 });
  }

  try {
    await rateLimitIp(request, 'view', 30, 60);
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    throw error;
  }

  const appointment = await getClientAppointment(token);
  if (!appointment) {
    return NextResponse.json({ error: 'Agendamento não encontrado.' }, { status: 404 });
  }
  return NextResponse.json({ appointment });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const { token } = await params;
  const parsed = tokenSchema.safeParse(token);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Link inválido.' }, { status: 404 });
  }

  try {
    await rateLimitIp(request, 'action', 10, 60);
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
    return NextResponse.json({ error: 'Requisição inválida.' }, { status: 400 });
  }

  const action = z
    .object({
      action: z.enum(['cancel', 'reschedule']),
      date: dateOnlySchema.optional(),
      time: timeSchema.optional(),
    })
    .safeParse(body);
  if (!action.success) {
    return NextResponse.json({ error: 'Requisição inválida.' }, { status: 400 });
  }

  if (action.data.action === 'cancel') {
    const result = await clientCancelAppointment(token);
    if (result === 'not-found') {
      return NextResponse.json({ error: 'Agendamento não encontrado.' }, { status: 404 });
    }
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 409 });
    return NextResponse.json({ ok: true });
  }

  const date = action.data.date;
  const time = action.data.time;
  if (!date || !time) {
    return NextResponse.json({ error: 'Escolha a nova data e horário.' }, { status: 400 });
  }
  const result = await clientRescheduleAppointment(token, date, time);
  if (result === 'not-found') {
    return NextResponse.json({ error: 'Agendamento não encontrado.' }, { status: 404 });
  }
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 409 });
  return NextResponse.json({ ok: true });
}
