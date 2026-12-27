import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@smartatende/database';

import { dateOnlySchema, uuidSchema } from '@smartatende/validation';
import { joinWaitlist } from '@/lib/agenda/client-booking';
import { ACTIVE_SUBSCRIPTION_STATUSES } from '@/lib/subscription-core';
import { enforceFixedWindowRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit-service';
import { getClientIp } from '@/lib/client-ip';

export const dynamic = 'force-dynamic';

/** Lista de espera do link público: sem horário na data, o cliente entra
 * na fila e é avisado pelo WhatsApp quando um horário é cancelado. */

const joinSchema = z.object({
  serviceId: uuidSchema.optional(),
  professionalId: uuidSchema.optional(),
  date: dateOnlySchema,
  name: z.string().trim().min(2, 'Informe seu nome.').max(80, 'Nome muito longo.'),
  whatsapp: z.string().trim().max(30, 'WhatsApp inválido.'),
  website: z.string().max(0, 'Envio bloqueado.').optional().or(z.literal('')),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
): Promise<NextResponse> {
  const { slug } = await params;

  try {
    const ip = await getClientIp();
    await enforceFixedWindowRateLimit(`ratelimit:waitlist:${slug}:${ip}`, 10, 60);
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
  const parsed = joinSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Revise os campos.' },
      { status: 400 },
    );
  }

  const tenant = await prisma.tenant.findUnique({
    where: { slug },
    select: { id: true, subscription: { select: { status: true } } },
  });
  if (!tenant) {
    return NextResponse.json({ error: 'Link não encontrado.' }, { status: 404 });
  }
  if (
    tenant.subscription === null ||
    !ACTIVE_SUBSCRIPTION_STATUSES.includes(tenant.subscription.status)
  ) {
    return NextResponse.json(
      { error: 'A agenda desta empresa está pausada no momento.' },
      { status: 409 },
    );
  }

  const phoneDigits = parsed.data.whatsapp.replace(/\D/g, '');
  if (!/^\d{10,11}$/.test(phoneDigits)) {
    return NextResponse.json(
      { error: 'Informe um WhatsApp válido com DDD, por exemplo (11) 99999-8888.' },
      { status: 400 },
    );
  }
  const normalizedPhone = `55${phoneDigits}`;

  let contactId: string;
  const existing = await prisma.contact.findFirst({
    where: { tenantId: tenant.id, phone: normalizedPhone },
    select: { id: true },
  });
  if (existing) {
    contactId = existing.id;
  } else {
    const created = await prisma.contact.create({
      data: {
        tenantId: tenant.id,
        name: parsed.data.name.trim(),
        phone: normalizedPhone,
        type: 'LEAD',
        source: 'MANUAL',
      },
      select: { id: true },
    });
    contactId = created.id;
  }

  const outcome = await joinWaitlist({
    tenantId: tenant.id,
    contactId,
    date: parsed.data.date,
    ...(parsed.data.serviceId ? { serviceId: parsed.data.serviceId } : {}),
    ...(parsed.data.professionalId ? { professionalId: parsed.data.professionalId } : {}),
  });
  if (outcome === 'past') {
    return NextResponse.json({ error: 'Escolha uma data futura.' }, { status: 400 });
  }
  if (outcome === 'invalid') {
    return NextResponse.json({ error: 'Serviço ou profissional inválido.' }, { status: 400 });
  }
  return NextResponse.json({
    ok: true,
    message: 'Você entrou na lista de espera! Se surgir um horário, avisamos pelo WhatsApp.',
  });
}
