// ─── Criação de tenant reutilizável ───────────────────────────────
// Extraído de app/actions/auth.ts para ser usado também pelo cadastro
// via Google (lib/auth/google-callback.ts): slug único derivado do
// nome, com sufixo aleatório em conflito. Sem server-only (o callback
// OAuth e os testes de integração importam direto).

import { randomBytes } from 'node:crypto';

import { prisma } from '@smartatende/database';

/** Deriva um slug de URL do nome (sem acentos, minúsculo, hífens). */
export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** Cria uma empresa (tenant) com slug único, anexando sufixo em conflito. */
export async function createTenantWithUniqueSlug(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  companyName: string,
  planId: string,
): Promise<{ id: string; slug: string }> {
  const base = slugify(companyName) || `empresa-${randomBytes(3).toString('hex')}`;
  let slug = base;

  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = await tx.tenant.findUnique({ where: { slug }, select: { id: true } });
    if (!existing) {
      return tx.tenant.create({ data: { slug, name: companyName, planId } });
    }
    slug = `${base.slice(0, 54)}-${randomBytes(3).toString('hex')}`;
  }

  throw new Error('Não foi possível gerar um identificador único para a empresa.');
}
