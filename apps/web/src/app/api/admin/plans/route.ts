import { NextResponse } from 'next/server';
import { adminPlanSchema, planLimitsOf } from '@smartatende/validation';

import { adminCreatePlan, listAdminPlans } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Lista de planos com contagem de assinantes (spec §9). */
export async function GET(): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;
  return NextResponse.json(await listAdminPlans());
}

/** Criação de plano — preço/limites no banco; nunca mexe em assinaturas. */
export async function POST(request: Request): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  const parsed = adminPlanSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados do plano inválidos.' }, { status: 400 });
  }

  const result = await adminCreatePlan({
    code: parsed.data.code,
    name: parsed.data.name,
    priceCents: parsed.data.priceCents,
    limits: planLimitsOf(parsed.data),
    adminUserId: auth.id,
  });
  if (result === 'duplicate') {
    return NextResponse.json({ error: 'Já existe um plano com este código.' }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}
