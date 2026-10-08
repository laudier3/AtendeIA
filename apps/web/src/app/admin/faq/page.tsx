import { CreateSupportFaqForm, SupportFaqRowActions } from '@/components/admin/admin-actions';
import { AdminBadge, AdminEmpty, AdminList, AdminPageHeader } from '@/components/admin/admin-ui';
import { listAdminSupportFaq } from '@/lib/admin/admin-core';

export const metadata = { title: 'FAQ Suporte' };

/**
 * Editor da FAQ do suporte do SaaS — a fonte única do chat de suporte do
 * painel (a IA responde SÓ com o que está aqui; fora da lista, ela indica
 * suporte@smartatende.com). A página /painel/ajuda continua como está —
 * esta tabela alimenta o novo chat.
 */
export default async function AdminSupportFaqPage() {
  const items = await listAdminSupportFaq();

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="FAQ Suporte"
        description="Perguntas frequentes que a IA de suporte usa no chat do painel dos clientes. Desativar um item o remove do chat na hora; fora da lista, a IA diz honestamente que não sabe e indica o e-mail de suporte."
      />

      <CreateSupportFaqForm />

      {items.length === 0 ? (
        <AdminEmpty title="Nenhuma FAQ cadastrada" hint="Adicione a primeira pergunta acima." />
      ) : (
        <AdminList>
          {items.map((item) => (
            <div key={item.id} className="space-y-2 rounded-xl px-3 py-3">
              <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                {item.question}
                {item.active ? (
                  <AdminBadge variant="default">Ativo</AdminBadge>
                ) : (
                  <AdminBadge variant="secondary">Inativo</AdminBadge>
                )}
              </span>
              <p className="text-xs whitespace-pre-wrap text-muted-foreground">{item.answer}</p>
              <span className="block">
                <SupportFaqRowActions
                  faqId={item.id}
                  active={item.active}
                  question={item.question}
                  answer={item.answer}
                />
              </span>
            </div>
          ))}
        </AdminList>
      )}
    </div>
  );
}
