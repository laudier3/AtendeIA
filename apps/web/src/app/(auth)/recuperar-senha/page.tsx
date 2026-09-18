import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AuthCard } from '@/components/auth/auth-card';
import { ForgotPasswordForm } from '@/components/auth/forgot-password-form';
import { getCurrentUser } from '@/lib/auth';

export const metadata: Metadata = { title: 'Recuperar senha — smartatende' };

/** Pedido de recuperação de senha (Fase 8, spec §5). */
export default async function RecuperarSenhaPage() {
  // Sessão válida → painel (quem já logou não precisa deste fluxo).
  if (await getCurrentUser()) redirect('/painel');

  return (
    <AuthCard
      title="Recuperar senha"
      description="Informe seu e-mail e enviaremos um link para você criar uma nova senha."
      footer={
        <>
          Lembrou a senha?{' '}
          <Link href="/entrar" className="font-medium text-primary hover:underline">
            Entrar
          </Link>
        </>
      }
    >
      <ForgotPasswordForm />
    </AuthCard>
  );
}
