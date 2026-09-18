import { NextResponse } from 'next/server';
import { uuidSchema } from '@smartatende/validation';

import { requireSuperAdminApi } from '@/lib/admin/authz';
import { revealAffiliatePixKey } from '@/lib/affiliate/affiliate-core';

export const dynamic = 'force-dynamic';

/**
 * Revela a chave PIX completa para o admin PAGAR o saque fora do sistema
 * (spec §28). Ação auditada; a chave nunca aparece em listas — só aqui,
 * sob demanda, e a resposta NÃO é cacheável.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Afiliado não encontrado.' }, { status: 404 });
  }

  const authSecret = process.env.AUTH_SECRET;
  if (!authSecret) {
    return NextResponse.json({ error: 'Servidor sem AUTH_SECRET configurado.' }, { status: 500 });
  }
  const key = await revealAffiliatePixKey(id, auth.id, authSecret);
  if (key === null) {
    return NextResponse.json({ error: 'Chave PIX não cadastrada.' }, { status: 404 });
  }
  return NextResponse.json({ key });
}
