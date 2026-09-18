import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma } from '@smartatende/database';
import { AuthCard } from '@/components/auth/auth-card';
import { RegisterForm } from '@/components/auth/register-form';
import { getCurrentUser } from '@/lib/auth';

export const metadata: Metadata = { title: 'Criar conta — smartatende' };
export const dynamic = 'force-dynamic';

/**
 * Registro. O plano vem de ?plano=CODE (CTA da landing); o código é
 * validado aqui no servidor e, se não existir, o cadastro cai no STARTER
 * (menor plano) — a action nunca confia na URL.
 *
 * ?ref=CODE (formato alternativo do link de afiliado, spec §6) redireciona
 * ao rastreador /indicacao/<code>, que planta o cookie assinado e volta
 * para cá sem o parâmetro (sem loop).
 */
export default async function RegistrarPage({
  searchParams,
}: {
  searchParams: Promise<{ plano?: string; ref?: string }>;
}) {
  // Sessão válida → painel (checagem real no servidor, sem loop).
  if (await getCurrentUser()) redirect('/painel');

  const { plano, ref } = await searchParams;
  if (ref && /^[A-Za-z0-9_-]{1,64}$/.test(ref)) {
    redirect(`/indicacao/${ref}`);
  }
  const plan = plano ? await prisma.plan.findUnique({ where: { code: plano } }) : null;

  return (
    <AuthCard
      title="Crie sua conta"
      description="Sua empresa, seu painel e a IA no WhatsApp em poucos minutos."
      footer={
        <>
          Já tem conta?{' '}
          <Link href="/entrar" className="font-medium text-primary hover:underline">
            Entrar
          </Link>
        </>
      }
    >
      <RegisterForm planCode={plan?.code} planName={plan?.name} />
    </AuthCard>
  );
}
