import type { Metadata } from 'next';
import Link from 'next/link';
import { AuthCard } from '@/components/auth/auth-card';
import { Banner } from '@/components/auth/fields';
import { BackgroundFx } from '@/components/shared/background-fx';

export const metadata: Metadata = { title: 'Descadastro — smartatende' };

/**
 * Confirmação pública do descadastro (Fase 8, LGPD §32). Sem dados no
 * estado da URL: só ok/invalido — nunca revela se o e-mail existiu.
 */
export default async function DescadastroConfirmadoPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status } = await searchParams;
  const ok = status === 'ok';

  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden px-4 py-14">
      <BackgroundFx />
      <AuthCard
        title="Descadastro"
        description={ok ? 'Seu pedido foi registrado.' : 'Não foi possível processar este link.'}
        footer={
          <>
            <Link href="/" className="font-medium text-primary hover:underline">
              Voltar para a página inicial
            </Link>
          </>
        }
      >
        <Banner tone={ok ? 'success' : 'destructive'}>
          {ok
            ? 'Descadastro confirmado: você não receberá mais e-mails de marketing deste remetente.'
            : 'Link inválido ou já expirado. Se você deseja parar de receber e-mails, use o link de descadastro de uma mensagem recente.'}
        </Banner>
      </AuthCard>
    </main>
  );
}
