import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { getEvolutionQr, isEvolutionConfigured } from '@/lib/evolution/evolution-instance';
import { enforceFixedWindowRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit-service';

export const dynamic = 'force-dynamic';

/**
 * Estado + QR da instância Evolution do tenant (polling do card, 5s).
 * Sessão validada ANTES de qualquer query (anti-IDOR: tudo escopado por
 * tenant). O QR sai DECRIPTADO aqui de propósito — é a credencial de
 * pareamento que o dono da conta escaneia (mesmo espírito do
 * verifyTokenEncrypted da Meta); token da instância e segredo do webhook
 * NUNCA saem. Rate limit por tenant protege o endpoint (o polling não
 * vira vetor de abuso da Evolution — cada GET pode disparar 1 refresh
 * de QR quando o atual venceu).
 */
export async function GET(): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  try {
    await enforceFixedWindowRateLimit(`ratelimit:evolution-status:${user.tenant.id}`, 40, 60);
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    throw error;
  }

  const { instance, qr } = await getEvolutionQr(user.tenant.id);
  return NextResponse.json({
    configured: isEvolutionConfigured(),
    instance,
    qr: qr
      ? { base64: qr.base64, count: qr.count, generatedAt: qr.generatedAt.toISOString() }
      : null,
  });
}
