import 'server-only';

import { redirect } from 'next/navigation';

import type { SessionUser } from '@/lib/auth';
import { getCurrentUser } from '@/lib/auth';
import { getAffiliateByUserId, type AffiliatePublic } from '@/lib/affiliate/affiliate-core';

export type AffiliatePageSession = {
  user: SessionUser;
  affiliate: AffiliatePublic;
};

/**
 * Guarda das páginas /afiliado: sessão → usuário → afiliado (papel REAL
 * do banco, derivado da sessão — nunca de input do cliente). Sem sessão
 * → login; sem afiliação → página "participar".
 */
export async function requireAffiliatePage(): Promise<AffiliatePageSession> {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');
  const affiliate = await getAffiliateByUserId(user.id);
  if (!affiliate) redirect('/afiliado/participar');
  return { user, affiliate };
}
