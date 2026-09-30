import Link from 'next/link';
import { buttonVariants, cn } from '@smartatende/ui';

/**
 * Botão "Assinar" (Fase 10): navega para a PÁGINA de checkout dedicada
 * (/painel/planos/checkout?plano=CODE). A sessão de checkout é criada no
 * SERVIDOR naquela página (preço nunca no client) e o pagamento acontece
 * no iframe embutido da Stripe; ao concluir, o cliente cai na tela de
 * agradecimento, que salva o cartão (padrão da assinatura Stripe) e leva
 * à integração do WhatsApp.
 */
export function SubscribeButton({
  planCode,
  planName,
  className,
}: {
  planCode: string;
  planName: string;
  className?: string;
}) {
  return (
    <Link
      href={`/painel/planos/checkout?plano=${encodeURIComponent(planCode)}`}
      className={cn(buttonVariants(), className)}
    >
      Assinar {planName}
    </Link>
  );
}
