import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { createAffiliate } from '@/lib/affiliate/affiliate-core';

export const dynamic = 'force-dynamic';

/**
 * Usuário autenticado torna-se afiliado (idempotente). O código é gerado
 * no SERVIDOR (aleatório, não sequencial) — o cliente nunca o escolhe.
 */
export async function POST(): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
  }

  const affiliate = await createAffiliate(user.id);
  return NextResponse.json({
    code: affiliate.code,
    status: affiliate.status,
    pixKeyType: affiliate.pixKeyType,
    pixKeyMasked: affiliate.pixKeyMasked,
  });
}
