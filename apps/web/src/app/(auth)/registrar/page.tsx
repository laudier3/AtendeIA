import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma } from '@smartatende/database';
import { AuthCard } from '@/components/auth/auth-card';
import { Banner } from '@/components/auth/fields';
import { GOOGLE_ERRO_TEXTS } from '@/components/auth/google-error-texts';
import { RegisterForm } from '@/components/auth/register-form';
import { getCurrentUser } from '@/lib/auth';
import { googleOAuthCredentials } from '@/lib/auth/google';

export const metadata: Metadata = { title: 'Criar conta — smartatende' };
export const dynamic = 'force-dynamic';

/**
 * Registro. O plano vem de ?plano=CODE (CTA da landing); o código é
 * validado aqui no servidor e, se não existir, o cadastro cai no STARTER
 * (menor plano) — a action nunca confia na URL. O cadastro com Google
 * usa o MESMO fluxo OAuth do login (?fluxo=registrar): o plano escolhido
 * viaja encriptado no state e é revalidado no banco pelo callback.
 *
 * ?ref=CODE (formato alternativo do link de afiliado, spec §6) redireciona
 * ao rastreador /indicacao/<code>, que planta o cookie assinado e volta
 * para cá sem o parâmetro (sem loop).
 * ?google=<motivo> mostra o desfecho do cadastro com Google (textos FIXOS).
 */
export default async function RegistrarPage({
  searchParams,
}: {
  searchParams: Promise<{ plano?: string; ref?: string; google?: string }>;
}) {
  // Sessão válida → painel (checagem real no servidor, sem loop).
  if (await getCurrentUser()) redirect('/painel');

  const { plano, ref, google } = await searchParams;
  if (ref && /^[A-Za-z0-9_-]{1,64}$/.test(ref)) {
    redirect(`/indicacao/${ref}`);
  }
  const plan = plano ? await prisma.plan.findUnique({ where: { code: plano } }) : null;

  const googleBanner = google ? (
    <Banner tone={GOOGLE_ERRO_TEXTS[google]?.tone ?? 'destructive'}>
      {GOOGLE_ERRO_TEXTS[google]?.text ?? 'Algo deu errado com o Google. Tente novamente.'}
    </Banner>
  ) : null;

  // Botão "Continuar com Google" só aparece com as DUAS credenciais do
  // OAuth no servidor (degradação honesta — spec §40). O plano escolhido
  // segue junto para o cadastro via Google preservá-lo.
  const googleAvailable = googleOAuthCredentials() !== null;
  const googleSignupHref = `/api/auth/google/start?fluxo=registrar${plan ? `&plano=${plan.code}` : ''}`;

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
      {googleBanner}
      <RegisterForm
        planCode={plan?.code}
        planName={plan?.name}
        googleAvailable={googleAvailable}
        googleSignupHref={googleSignupHref}
      />
    </AuthCard>
  );
}
