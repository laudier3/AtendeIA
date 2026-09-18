import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AuthCard } from '@/components/auth/auth-card';
import { Banner } from '@/components/auth/fields';
import { ResetPasswordForm } from '@/components/auth/reset-password-form';
import { getCurrentUser } from '@/lib/auth';
import { validateResetToken } from '@/lib/email/flows';

export const metadata: Metadata = { title: 'Redefinir senha — smartatende' };

/**
 * Redefinição de senha (Fase 8, spec §7). O token é validado no servidor
 * APENAS para exibição (não consome — o consumo é atômico no submit, com
 * rate limit próprio). Token inválido mostra aviso genérico sem revelar
 * se o token existiu.
 */
export default async function RedefinirSenhaPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  // Sessão válida → painel.
  if (await getCurrentUser()) redirect('/painel');

  const { token } = await searchParams;
  const valid = await validateResetToken(token ?? '');

  if (!valid) {
    return (
      <AuthCard
        title="Redefinir senha"
        description="Este link não está mais disponível."
        footer={
          <>
            <Link href="/recuperar-senha" className="font-medium text-primary hover:underline">
              Solicitar novo link
            </Link>
          </>
        }
      >
        <Banner tone="destructive">
          Link inválido, expirado ou já utilizado. Solicite uma nova recuperação de senha.
        </Banner>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Redefinir senha"
      description="Crie uma nova senha. Por segurança, você será desconectado de todos os dispositivos."
      footer={
        <>
          Não recebeu o link?{' '}
          <Link href="/recuperar-senha" className="font-medium text-primary hover:underline">
            Solicitar novo link
          </Link>
        </>
      }
    >
      <ResetPasswordForm token={token ?? ''} />
    </AuthCard>
  );
}
