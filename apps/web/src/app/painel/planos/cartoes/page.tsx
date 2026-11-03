import { redirect } from 'next/navigation';

/**
 * Rota legada da aba "Cartões": a área completa (faturas + método de
 * pagamento) agora vive em /painel/financeiro. Redirect permanente para
 * links antigos e favoritos não quebrarem.
 */
export default function CartoesPage() {
  redirect('/painel/financeiro');
}
