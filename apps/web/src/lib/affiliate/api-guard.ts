import 'server-only';

import { NextResponse } from 'next/server';

import type { SessionUser } from '@/lib/auth';
import { getCurrentUser } from '@/lib/auth';
import { getAffiliateByUserId, type AffiliatePublic } from '@/lib/affiliate/affiliate-core';

export type AffiliateSession = {
  user: SessionUser;
  affiliate: AffiliatePublic;
};

/**
 * Guarda comum das APIs /api/affiliate: sessão → usuário → afiliado.
 * Toda rota deriva o affiliateId DA SESSÃO — nunca de parâmetro do
 * cliente (anti-IDOR: o afiliado só enxerga os próprios dados).
 */
export async function requireAffiliateApi(): Promise<AffiliateSession | NextResponse> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
  }
  const affiliate = await getAffiliateByUserId(user.id);
  if (!affiliate) {
    return NextResponse.json({ error: 'Você não é um afiliado.' }, { status: 403 });
  }
  return { user, affiliate };
}
