import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { ProfessionalShell } from '@/components/profissional/professional-shell';
import { getActiveProfessionalAccessByUser } from '@/lib/agenda/professional-access';
import { getCurrentUser } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { default: 'Área do profissional — smartatende', template: '%s — smartatende' },
};

/**
 * Área restrita do PROFISSIONAL (spec de evolução §6). O gate resolve a
 * linha ProfessionalAccess ATIVA do usuário logado a CADA request — o
 * acesso desativado bloqueia na hora, sem esperar sessão expirar; id de
 * tenant/profissional nunca vem da URL. Sem acesso ativo e sem vínculo
 * de gestão, o usuário vê a tela honesta de "sem acesso".
 */
export default async function ProfessionalLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');

  const access = await getActiveProfessionalAccessByUser(user.id);
  if (!access) {
    // Usuário COM painel de empresa (não é profissional-only) → painel.
    if (user.tenant.role !== 'PROFESSIONAL') redirect('/painel');
    return (
      <main className="flex min-h-svh items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-border/60 bg-card/60 p-6 text-center">
          <h1 className="text-lg font-semibold tracking-tight">Sem acesso ativo</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Seu acesso de profissional ({user.email}) não está ativo. Peça à empresa para
            reativá-lo.
          </p>
        </div>
      </main>
    );
  }

  return (
    <ProfessionalShell
      userName={user.name}
      tenantName={access.tenantName}
      professionalName={access.professionalName}
    >
      {children}
    </ProfessionalShell>
  );
}
