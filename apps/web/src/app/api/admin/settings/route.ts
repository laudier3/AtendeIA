import { NextResponse } from 'next/server';
import { adminAffiliateSettingsSchema } from '@smartatende/validation';

import { adminUpdateAffiliateSettings } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';
import { getAffiliateSettings } from '@/lib/affiliate/settings';

export const dynamic = 'force-dynamic';

/** Configurações do programa de afiliados (spec §33 — nunca hardcoded). */
export async function GET(): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const settings = await getAffiliateSettings();
  return NextResponse.json(settings);
}

/** Atualização das regras do programa (comissão/janela/saque/planos). */
export async function PATCH(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  const parsed = adminAffiliateSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Configurações inválidas.' }, { status: 400 });
  }

  await adminUpdateAffiliateSettings({
    programEnabled: parsed.data.programEnabled,
    commissionAmountCents: parsed.data.commissionAmountCents,
    attributionWindowDays: parsed.data.attributionWindowDays,
    minimumPayoutCents: parsed.data.minimumPayoutCents,
    eligiblePlanCodes: parsed.data.eligiblePlanCodes,
    adminUserId: auth.id,
  });
  return NextResponse.json({ ok: true });
}
