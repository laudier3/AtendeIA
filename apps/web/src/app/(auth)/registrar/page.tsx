import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma } from '@smartatende/database';
import { AuthCard } from '@/components/auth/auth-card';
import { Banner } from '@/components/auth/fields';
import { GOOGLE_ERRO_TEXTS } from '@/components/auth/google-error-texts';
import { InviteRegisterForm } from '@/components/auth/invite-register-form';
import { RegisterForm } from '@/components/auth/register-form';
import { resolveInviteToken } from '@/lib/agenda/professional-access';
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
  searchParams: Promise<{ plano?: string; ref?: string; google?: string; convite?: string }>;
}) {
  // Sessão válida → painel (checagem real no servidor, sem loop).
  if (await getCurrentUser()) redirect('/painel');

  const { plano, ref, google, convite } = await searchParams;
  if (ref && /^[A-Za-z0-9_-]{1,64}$/.test(ref)) {
    redirect(`/indicacao/${ref}`);
  }

  // Convite de profissional (spec de evolução §6): token resolvido no
  // BANCO (hash-only) — nunca confiar no parâmetro. Inválido/expirado →
  // aviso honesto, sem formulário.
  if (convite && /^[A-Za-z0-9_-]{20,200}$/.test(convite)) {
    const invite = await resolveInviteToken(convite);
    if (invite) {
      return (
        <AuthCard
          title="Ative seu acesso profissional"
          description="Crie sua conta para acompanhar a agenda de atendimentos da empresa."
          footer={
            <>
              Já tem conta?{' '}
              <Link href="/entrar" className="font-medium text-primary hover:underline">
                Entre
              </Link>{' '}
              com o e-mail do convite e o acesso ativa sozinho.
            </>
          }
        >
          <InviteRegisterForm
            token={convite}
            email={invite.email}
            companyName={invite.tenantName}
            professionalName={invite.professionalName}
          />
        </AuthCard>
      );
    }
    return (
      <AuthCard
        title="Convite indisponível"
        description="Este convite não é válido, expirou ou já foi usado."
        footer={
          <Link href="/entrar" className="font-medium text-primary hover:underline">
            Ir para o login
          </Link>
        }
      >
        <Banner tone="destructive">
          Peça à empresa um novo convite ou entre com a sua conta, se já tiver uma.
        </Banner>
      </AuthCard>
    );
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
