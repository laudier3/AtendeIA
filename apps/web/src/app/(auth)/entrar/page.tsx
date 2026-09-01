import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AuthCard } from '@/components/auth/auth-card';
import { LoginForm } from '@/components/auth/login-form';
import { getCurrentUser } from '@/lib/auth';

export const metadata: Metadata = { title: 'Entrar — AtendeIA' };

export default async function EntrarPage() {
  // Sessão válida → painel. Checagem real no servidor (o proxy não
  // redireciona /entrar — evita loop com cookie inválido).
  if (await getCurrentUser()) redirect('/painel');

  return (
    <AuthCard
      title="Bem-vindo de volta"
      description="Entre para acessar o painel da sua empresa."
      footer={
        <>
          Ainda não tem conta?{' '}
          <Link href="/registrar" className="font-medium text-primary hover:underline">
            Criar conta
          </Link>
        </>
      }
    >
      <LoginForm />
    </AuthCard>
  );
}
