import { NextResponse } from 'next/server';
import { pixKeySchema } from '@smartatende/validation';

import { requireAffiliateApi } from '@/lib/affiliate/api-guard';
import { PixKeyError, updateAffiliatePixKey } from '@/lib/affiliate/affiliate-core';
import type { PixKeyType } from '@/lib/affiliate/pix';

export const dynamic = 'force-dynamic';

/**
 * Cadastro/alteração da chave PIX (spec §24/§25): validada com máscara
 * por tipo, criptografada AES-256-GCM (AUTH_SECRET) e exposta apenas
 * mascarada. Alterações entram no histórico e são auditadas SEM a chave.
 */
export async function PATCH(request: Request): Promise<Response> {
  const auth = await requireAffiliateApi();
  if (auth instanceof NextResponse) return auth;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }

  const parsed = pixKeySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Chave PIX inválida.' }, { status: 400 });
  }

  const authSecret = process.env.AUTH_SECRET;
  if (!authSecret) {
    return NextResponse.json(
      { error: 'Configuração do servidor incompleta (AUTH_SECRET).' },
      { status: 500 },
    );
  }

  try {
    const result = await updateAffiliatePixKey({
      userId: auth.user.id,
      affiliateId: auth.affiliate.id,
      type: parsed.data.type as PixKeyType,
      value: parsed.data.value,
      authSecret,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof PixKeyError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
