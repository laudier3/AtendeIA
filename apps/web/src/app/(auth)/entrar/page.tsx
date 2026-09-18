import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AuthCard } from '@/components/auth/auth-card';
import { Banner } from '@/components/auth/fields';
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
const GOOGLE_ERRO_TEXTS: Record<
  string,
  { tone: 'success' | 'destructive' | 'info'; text: string }
> = {
  negado: { tone: 'info', text: 'Autorização com o Google cancelada. Nada foi alterado.' },
  estado: { tone: 'destructive', text: 'Não foi possível validar a solicitação. Tente novamente.' },
  codigo: {
    tone: 'destructive',
    text: 'A autorização com o Google expirou. Tente entrar com o Google novamente.',
  },
  rede: {
    tone: 'destructive',
    text: 'Não foi possível falar com o Google agora. Tente em instantes.',
  },
  config: {
    tone: 'destructive',
    text: 'O login com Google não está configurado neste servidor. Entre com e-mail e senha.',
  },
  interno: {
    tone: 'destructive',
    text: 'Algo deu errado no login com o Google. Tente novamente em instantes.',
  },
  'email-nao-verificado': {
    tone: 'destructive',
    text: 'Sua conta Google não tem um e-mail confirmado. Entre com e-mail e senha.',
  },
  'email-pendente': {
    tone: 'destructive',
    text: 'Já existe uma conta com este e-mail, mas ela ainda não foi confirmada. Entre com e-mail e senha (ou reenvie o link de confirmação) e depois vincule o Google pelo perfil.',
  },
  limite: {
    tone: 'destructive',
    text: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.',
  },
  bloqueado: {
    tone: 'destructive',
    text: 'Esta conta foi bloqueada. Entre em contato com o suporte.',
  },
};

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
