'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { prisma } from '@smartatende/database';

import { saveAgent } from '@/lib/ai/agent-store';
import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';

/**
 * Server Action do editor de personalidade da IA (spec §7). Permissão
 * revalidada no SERVIDOR e tenant da sessão. A regra de honestidade é do
 * prompt (a IA nunca diz ser pessoa real) — o editor configura nome, tom,
 * personalidade, emojis, tamanho e idioma.
 */

export type AgentState = {
  errors?: { [field: string]: string[] };
  message?: string;
  /** true = mensagem de sucesso (o form escolhe o tom do banner). */
  ok?: boolean;
};

const RESPONSE_LENGTHS = ['curto', 'medio', 'longo'] as const;

const agentSchema = z.object({
  name: z.string().trim().min(2, 'Nome muito curto.').max(80, 'Nome muito longo.'),
  personality: z
    .string()
    .trim()
    .min(2, 'Personalidade muito curta.')
    .max(200, 'Personalidade muito longa.'),
  tone: z.string().trim().min(2, 'Tom muito curto.').max(200, 'Tom muito longo.'),
  language: z.string().trim().min(2, 'Idioma muito curto.').max(30, 'Idioma muito longo.'),
  objective: z.string().trim().min(2, 'Objetivo muito curto.').max(1000, 'Objetivo muito longo.'),
  useEmojis: z.boolean(),
  responseLength: z.enum(RESPONSE_LENGTHS),
});

export async function saveAgentAction(
  _prevState: AgentState,
  formData: FormData,
): Promise<AgentState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar configurações.' };
  }

  const parsed = agentSchema.safeParse({
    name: formData.get('name'),
    personality: formData.get('personality'),
    tone: formData.get('tone'),
    language: formData.get('language'),
    objective: formData.get('objective'),
    // Checkbox só existe no FormData quando marcado.
    useEmojis: formData.get('useEmojis') === 'on',
    responseLength: formData.get('responseLength'),
  });
  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  try {
    await saveAgent(user.tenant.id, parsed.data);
    await prisma.auditLog.create({
      data: { action: 'agent.update', userId: user.id, tenantId: user.tenant.id },
    });
  } catch (error) {
    console.error('[painel] falha ao salvar personalidade da IA:', error);
    return { message: 'Não foi possível salvar. Tente novamente em instantes.' };
  }

  revalidatePath('/painel/ia/agente');
  revalidatePath('/painel/ia');
  return { ok: true, message: 'Personalidade salva. A IA já usa essas preferências.' };
}
