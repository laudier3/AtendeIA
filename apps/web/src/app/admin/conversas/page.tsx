import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
  AdminSearchForm,
} from '@/components/admin/admin-ui';
import { CONVERSATION_STATUS_LABELS, type ConversationStatusKey } from '@/components/painel/labels';
import { listAdminConversations } from '@/lib/admin/admin-core';
import { formatDateTime } from '@/lib/admin/admin-format';

export const metadata = { title: 'Conversas' };

type SearchParams = Promise<{ q?: string | string[]; page?: string | string[] }>;

const PAGE_SIZE = 20;

function parsePage(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

function parseQ(raw: string | string[] | undefined): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = value?.trim().slice(0, 200);
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/** Conversas de todos os tenants (visão de suporte — spec §5). */
export default async function AdminConversationsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const q = parseQ(params.q);

  const { total, rows } = await listAdminConversations({ page, pageSize: PAGE_SIZE, q });

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Conversas"
        description={`${total} conversa${total === 1 ? '' : 's'} em toda a plataforma.`}
      />

      <AdminSearchForm
        action="/admin/conversas"
        defaultValue={q}
        placeholder="Buscar por contato ou mensagem"
      />

      {rows.length === 0 ? (
        <AdminEmpty title="Nenhuma conversa encontrada" />
      ) : (
        <AdminList>
          {rows.map((row) => {
            const conversation = row as {
              id: string;
              status: string;
              lastMessagePreview: string | null;
              lastMessageAt: Date;
              createdAt: Date;
              tenant: { id: string; name: string; slug: string };
              contact: { name: string; phone: string | null };
            };
            return (
              <div
                key={conversation.id}
                className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {conversation.contact.name}
                    <AdminBadge variant="outline">
                      {CONVERSATION_STATUS_LABELS[conversation.status as ConversationStatusKey] ??
                        conversation.status}
                    </AdminBadge>
                    <AdminBadge variant="secondary">{conversation.tenant.name}</AdminBadge>
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {conversation.contact.phone ?? 'sem telefone'} · última atividade{' '}
                    {formatDateTime(conversation.lastMessageAt)}
                  </span>
                </span>
              </div>
            );
          })}
        </AdminList>
      )}

      <AdminPagination
        page={page}
        pageSize={PAGE_SIZE}
        total={total}
        basePath="/admin/conversas"
        searchParams={params}
      />
    </div>
  );
}
