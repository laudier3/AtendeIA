import { NextResponse } from 'next/server';
import { adminUserUpdateSchema, uuidSchema } from '@smartatende/validation';

import { adminUpdateUser, getAdminUserDetail } from '@/lib/admin/admin-core';
import { requireSuperAdminApi } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

/** Detalhe do usuário (nunca expõe senha/token — spec §6). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Usuário não encontrado.' }, { status: 404 });
  }
  const user = await getAdminUserDetail(id);
  if (!user) return NextResponse.json({ error: 'Usuário não encontrado.' }, { status: 404 });
  return NextResponse.json(user);
}

/** Edição dos campos permitidos (nome/bloqueio) + auditoria (spec §6). */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await requireSuperAdminApi();
  if (auth instanceof NextResponse) return auth;

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Usuário não encontrado.' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  const parsed = adminUserUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  const result = await adminUpdateUser({
    userId: id,
    name: parsed.data.name,
    blocked: parsed.data.blocked,
    adminUserId: auth.id,
  });
  if (result === 'not_found') {
    return NextResponse.json({ error: 'Usuário não encontrado.' }, { status: 404 });
  }
  if (result === 'self') {
    return NextResponse.json({ error: 'Você não pode bloquear a si mesmo.' }, { status: 409 });
  }
  if (result === 'last_admin') {
    return NextResponse.json(
      { error: 'Não é possível bloquear o último SUPER_ADMIN ativo.' },
      { status: 409 },
    );
  }
  return NextResponse.json({ ok: true });
}
