import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { getCurrentUser } from '@/lib/auth';
import { searchContacts } from '@/lib/contacts';
import { enforceFixedWindowRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit-service';

export const dynamic = 'force-dynamic';

/**
 * Busca de contatos do tenant para o seletor de cliente do formulário de
 * agendamento (nome ou telefone, máx. 10). Escopo sempre da SESSÃO.
 */
const querySchema = z.object({
  query: z.string().trim().max(120).optional(),
});

export async function GET(request: NextRequest): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  try {
    await enforceFixedWindowRateLimit(`ratelimit:agenda-contacts:${user.tenant.id}`, 30, 60);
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

  const contacts = await searchContacts(user.tenant.id, parsed.data.query ?? '');
  return NextResponse.json(contacts);
}
