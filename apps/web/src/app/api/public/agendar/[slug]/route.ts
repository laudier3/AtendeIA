import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { dateOnlySchema, uuidSchema } from '@smartatende/validation';
import { createPublicAppointment, publicSlots } from '@/lib/public-booking';
import { enforceFixedWindowRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit-service';
import { getClientIp } from '@/lib/client-ip';

export const dynamic = 'force-dynamic';

/**
 * API pública do link de agendamento (/agendar/[slug]).
 * - GET: horários livres de uma data (+ motivos quando vazio) — rate limit
 *   por IP para o polling do calendário.
 * - POST: reserva com validação estrita (nome, WhatsApp BR, data/hora) e
 *   honeypot anti-bot. Nunca confirma pagamento nem envia mensagem aqui —
 *   só cria o agendamento (status PENDING quando a empresa pede confirmação).
 * Nada de dados internos vaza: apenas o que o link público já mostra.
 */

const timeSchema = z.string().regex(/^\d{2}:\d{2}$/, 'Horário inválido.');

const bookSchema = z.object({
  serviceId: uuidSchema,
  professionalId: uuidSchema.optional(),
  date: dateOnlySchema,
  time: timeSchema,
  name: z.string().trim().min(2, 'Informe seu nome.').max(80, 'Nome muito longo.'),
  whatsapp: z.string().trim().max(30, 'WhatsApp inválido.'),
  // Honeypot: campo invisível que bots preenchem — humanos deixam vazio.
  website: z.string().max(0, 'Envio bloqueado.').optional().or(z.literal('')),
});

async function rateLimitIp(
  request: NextRequest,
  key: string,
  limit: number,
  windowSeconds: number,
) {
  const ip = await getClientIp();
  await enforceFixedWindowRateLimit(`ratelimit:public-agendar:${key}:${ip}`, limit, windowSeconds);
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
): Promise<NextResponse> {
  const { slug } = await params;

  try {
    await rateLimitIp(request, slug, 60, 60);
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    throw error;
  }

  const search = Object.fromEntries(request.nextUrl.searchParams);
  const query = z
    .object({
      date: dateOnlySchema,
      serviceId: uuidSchema.optional(),
      professionalId: uuidSchema.optional(),
    })
    .safeParse(search);
  if (!query.success) {
    return NextResponse.json({ error: 'Parâmetros inválidos.' }, { status: 400 });
  }

  const result = await publicSlots(slug, query.data.date, {
    ...(query.data.serviceId ? { serviceId: query.data.serviceId } : {}),
    ...(query.data.professionalId ? { professionalId: query.data.professionalId } : {}),
  });
  if (result === 'not-found') {
    return NextResponse.json({ error: 'Link de agendamento não encontrado.' }, { status: 404 });
  }
  if (result === 'unavailable') {
    return NextResponse.json(
      { error: 'A agenda desta empresa está pausada no momento.' },
      { status: 409 },
    );
  }
  return NextResponse.json({ date: query.data.date, slots: result.slots, reasons: result.reasons });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
): Promise<NextResponse> {
  const { slug } = await params;

  try {
    await rateLimitIp(request, `book:${slug}`, 10, 60);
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
  const parsed = bookSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Revise os campos.' },
      { status: 400 },
    );
  }

  const result = await createPublicAppointment(slug, {
    name: parsed.data.name,
    phone: parsed.data.whatsapp,
    serviceId: parsed.data.serviceId,
    ...(parsed.data.professionalId ? { professionalId: parsed.data.professionalId } : {}),
    date: parsed.data.date,
    time: parsed.data.time,
  });
  if (result === 'not-found') {
    return NextResponse.json({ error: 'Link de agendamento não encontrado.' }, { status: 404 });
  }
  if (result === 'unavailable') {
    return NextResponse.json(
      { error: 'A agenda desta empresa está pausada no momento.' },
      { status: 409 },
    );
  }
  if (!result.ok) {
    // Motivos do núcleo são honestos e em pt-BR (horário ocupado,
    // antecedência, bloqueio…) — vão direto para a tela do cliente.
    return NextResponse.json({ error: result.error }, { status: 409 });
  }
  return NextResponse.json({ ok: true, appointment: result.appointment });
}
