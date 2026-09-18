import { PixKeyForm } from '@/components/afiliado/affiliate-actions';
import { requireAffiliatePage } from '@/lib/affiliate/page-guard';

export const metadata = { title: 'Chave PIX' };

/**
 * Chave PIX (spec §24/§25): a chave viva NUNCA volta ao frontend depois de
 * salva — só a máscara. A gravação é criptografada (AES-256-GCM derivado
 * de AUTH_SECRET), o histórico fica em banco e toda alteração é auditada
 * sem a chave no log.
 */
export default async function AffiliatePixKeyPage() {
  const { affiliate } = await requireAffiliatePage();

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Chave PIX</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Cadastre a chave para receber seus saques. O administrador paga por PIX fora do sistema e
          registra o comprovante aqui.
        </p>
      </section>

      <section className="max-w-2xl rounded-2xl border border-border/60 bg-card/60 p-4">
        <PixKeyForm currentType={affiliate.pixKeyType} currentMasked={affiliate.pixKeyMasked} />
      </section>

      <p className="text-xs text-muted-foreground">
        Sua chave é armazenada criptografada. Ela só é exibida por completo para o administrador no
        momento do pagamento — e essa visualização fica registrada na auditoria.
      </p>
    </div>
  );
}
