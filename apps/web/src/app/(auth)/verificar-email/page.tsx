import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthCard } from '@/components/auth/auth-card';
import { ResendVerificationForm } from '@/components/auth/resend-verification-form';
import { getCurrentUser } from '@/lib/auth';

export const metadata: Metadata = { title: 'Verifique seu e-mail — smartatende' };

/**
 * Interstício do gate de confirmação (Fase 8, spec §5): após o cadastro
 * com mailer configurado, o usuário cai aqui SEM sessão. O link do e-mail
 * confirma via /api/auth/confirmar-email e o login então abre.
 */
export default async function VerificarEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string }>;
}) {
  // Sessão válida → painel (quem já logou não precisa desta página).
  if (await getCurrentUser()) redirect('/painel');

  const { email } = await searchParams;

  return (
    <AuthCard
      title="Confirme seu e-mail"
      description="Enviamos um link de confirmação. Clique nele para ativar sua conta e entrar no painel."
      footer={
        <>
          Já confirmou?{' '}
          <a href="/entrar" className="font-medium text-primary hover:underline">
            Entrar
          </a>
        </>
      }
    >
      <ResendVerificationForm initialEmail={email ?? ''} />
    </AuthCard>
  );
}
