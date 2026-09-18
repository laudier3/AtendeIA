import 'server-only';

import { notFound, redirect } from 'next/navigation';
import { NextResponse } from 'next/server';

import { getCurrentUser, type SessionUser } from '@/lib/auth';

/**
 * Autorização da área /admin — a ÚNICA porta de entrada é o papel GLOBAL
 * `SUPER_ADMIN` em User.globalRole (papéis de tenant — OWNER/ADMIN/… —
 * NUNCA dão acesso, spec §3). Cada página RSC e cada API revalidam no
 * servidor; o frontend nunca é confiável para autorização.
 */

/** Página RSC: sem sessão → login; sem SUPER_ADMIN → 404 (não revela a área). */
export async function requireSuperAdmin(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');
  if (user.globalRole !== 'SUPER_ADMIN') notFound();
  return user;
}

/** API: sem sessão → 401 JSON; sem SUPER_ADMIN → 403 JSON (anti-IDOR). */
export async function requireSuperAdminApi(): Promise<SessionUser | NextResponse> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 });
  }
  if (user.globalRole !== 'SUPER_ADMIN') {
    return NextResponse.json({ error: 'Acesso negado.' }, { status: 403 });
  }
  return user;
}

export function isSuperAdmin(user: SessionUser | null): boolean {
  return user?.globalRole === 'SUPER_ADMIN';
}
