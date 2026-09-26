import { NextResponse } from 'next/server';

import { getConversationMessagesWithStatus } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';
import { uuidSchema } from '@smartatende/validation';

export const dynamic = 'force-dynamic';

/**
 * Feed das mensagens de UMA conversa para o polling do painel (3s).
 *
 * Sem `cache()` de propósito: cada chamada lê o banco (frescor é o
 * requisito). 404 cobre IDOR (conversa de outro tenant) E conversa
 * deletada — o client usa o status para parar o poll e voltar à lista.
 * Mesma postura do sino (notifications): sessão validada ANTES da query,
 * cadência ditada pelo client, limit_req global do nginx protege.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Conversa inválida.' }, { status: 400 });
  }

  const messages = await getConversationMessagesWithStatus(user.tenant.id, id);
  if (messages === null) {
    return NextResponse.json({ error: 'Conversa não encontrada.' }, { status: 404 });
  }
  return NextResponse.json({ messages });
}
