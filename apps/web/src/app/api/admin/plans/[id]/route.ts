import { NextResponse } from 'next/server';
import { adminPlanSchema, planLimitsOf, uuidSchema } from '@smartatende/validation';

import { adminUpdatePlan } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/**
 * Edição de plano (preço/limites/ativo). Nunca altera assinaturas
 * existentes sem confirmação explícita (spec §9).
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Plano não encontrado.' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  // PATCH parcial: code é obrigatório no schema de criação, mas aqui é
  // opcional (não se renomeia código em edição — mantém URLs/checkouts).
  const partial = adminPlanSchema.partial().safeParse(body);
  if (!partial.success || partial.data.code !== undefined) {
    return NextResponse.json({ error: 'Dados do plano inválidos.' }, { status: 400 });
  }

  const data = partial.data;
  const limits = planLimitsOf(data);
  const result = await adminUpdatePlan({
    planId: id,
    name: data.name,
    priceCents: data.priceCents,
    active: data.active,
    limits: Object.keys(limits).length > 0 ? limits : undefined,
    adminUserId: auth.id,
  });
  if (result.status === 'not_found') {
    return NextResponse.json({ error: 'Plano não encontrado.' }, { status: 404 });
  }
  return NextResponse.json({
    ok: true,
    // Desativar plano cancela as assinaturas ativas dele — o admin vê
    // quantas foram cortadas (o componente também confirma antes).
    message:
      result.cancelledSubscriptions > 0
        ? `Plano desativado — ${result.cancelledSubscriptions} assinatura(s) cancelada(s).`
        : undefined,
  });
}
