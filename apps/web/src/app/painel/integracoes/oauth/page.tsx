import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { OAuthNumberPicker } from '@/components/painel/oauth-number-picker';
import { requireTenantSession } from '@/lib/analytics';
import { decryptOAuthPayload } from '@/lib/whatsapp/oauth';
import { getOAuthCookie } from '@/lib/whatsapp/oauth-cookie';

export const metadata: Metadata = { title: 'Escolher número' };

/**
 * Página de escolha do OAuth (Fase 9): o callback da Meta redireciona
 * para cá quando a conta autorizada tem MAIS de um número. O payload
 * (token + números) vive no cookie httpOnly encriptado por 10 min —
 * ausente/expirado/adulterado → volta para Integrações com o aviso.
 */
export default async function OAuthNumberPickerPage() {
  await requireTenantSession();

  const encoded = await getOAuthCookie();
  const payload = encoded ? decryptOAuthPayload(encoded, process.env.AUTH_SECRET ?? '') : null;
  if (!payload || payload.numbers.length === 0) {
    redirect('/painel/integracoes?oauth=expirado');
  }

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Escolher número</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Sua conta do Facebook tem mais de um número de WhatsApp. Escolha qual conectar.
        </p>
      </section>

      <OAuthNumberPicker numbers={payload.numbers} />

      <p className="text-sm text-muted-foreground">
        Não é o número que você queria?{' '}
        <Link href="/painel/integracoes" className="underline underline-offset-4">
          Cancelar e voltar para Integrações
        </Link>
      </p>
    </div>
  );
}
