import { NextRequest } from 'next/server';

import { requireTenantSession } from '@/lib/analytics';
import { exportContactsCsv, type ContactTypeKey } from '@/lib/contacts';

export const dynamic = 'force-dynamic';

/** Allowlist para ?tipo= (nunca string livre em query Prisma). */
function parseType(raw: string | null): 'ALL' | ContactTypeKey {
  if (raw === 'LEAD' || raw === 'CLIENT') return raw;
  return 'ALL';
}

/**
 * Export CSV dos contatos do tenant (Fase 9): download nativo via
 * <a href> — funciona sem JS e não duplica os dados no client. CSV com
 * BOM UTF-8 e separador ; (convenção pt-BR/Excel). Mesmos filtros da
 * lista (?tipo e ?q), gerados no servidor e escopados por tenant.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const user = await requireTenantSession();

  const { searchParams } = request.nextUrl;
  const type = parseType(searchParams.get('tipo'));
  const q = (searchParams.get('q') ?? '').slice(0, 100);

  const csv = await exportContactsCsv(user.tenant.id, { type, q });
  const date = new Date().toISOString().slice(0, 10);

  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="contatos-${date}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}
