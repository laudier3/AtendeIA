import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AuthCard } from '@/components/auth/auth-card';
import { Banner } from '@/components/auth/fields';
import { GOOGLE_ERRO_TEXTS } from '@/components/auth/google-error-texts';
import { LoginForm } from '@/components/auth/login-form';
import { getCurrentUser } from '@/lib/auth';
import { googleOAuthCredentials } from '@/lib/auth/google';

export const metadata: Metadata = { title: 'Entrar — smartatende' };

/**
 * Login. Banners por searchParams (Fase 8): ?confirmacao=ok|invalida
 * (desfecho do link de confirmação), ?senha-alterada=1 (reset) e
 * ?google=<motivo> (desfecho do login com Google — textos FIXOS por
 * código, nunca echo de erro).
 */

export default async function EntrarPage({
  searchParams,
}: {
  searchParams: Promise<{
    confirmacao?: string;
    'senha-alterada'?: string;
    google?: string;
  }>;
}) {
  // Sessão válida → painel. Checagem real no servidor (o proxy não
  // redireciona /entrar — evita loop com cookie inválido).
  if (await getCurrentUser()) redirect('/painel');

  const params = await searchParams;
  const google = params.google ? GOOGLE_ERRO_TEXTS[params.google] : undefined;
  const banner = google ? (
    <Banner tone={google.tone}>{google.text}</Banner>
  ) : params.confirmacao === 'ok' ? (
    <Banner tone="success">E-mail confirmado! Entre com sua senha para acessar o painel.</Banner>
  ) : params.confirmacao === 'invalida' ? (
    <Banner tone="destructive">
      Link de confirmação inválido ou expirado. Tente entrar para reenviar o link.
    </Banner>
  ) : params['senha-alterada'] === '1' ? (
    <Banner tone="success">Senha alterada! Entre com a nova senha.</Banner>
  ) : null;

  // Botão "Continuar com Google" só aparece com as DUAS credenciais
  // do OAuth no servidor (degradação honesta — spec §40): só client_id
  // sem secret quebraria o callback em 'config'.
  const googleAvailable = googleOAuthCredentials() !== null;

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
      {banner}
      <LoginForm googleAvailable={googleAvailable} />
    </AuthCard>
  );
}
