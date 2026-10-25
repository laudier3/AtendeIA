'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';
import { companyInfoSchema } from '@smartatende/validation';

import { saveCompanyInfo } from '@/lib/ai/company-info-core';
import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';

/**
 * Server Action do formulário "dados da empresa" (IA). A permissão é
 * revalidada no SERVIDOR e o tenant vem da sessão — o client nunca
 * informa escopo (spec: nunca confiar no frontend para autorização).
 * Serviços NÃO são salvos aqui desde a Fase 12: o catálogo central
 * (/painel/agenda/servicos) é a fonte da verdade. Sincronização
 * (out/2026): sobre/endereço gravam no CompanyConfig — mesma fonte do
 * modal de configuração.
 */

export type CompanyInfoState = {
  errors?: {
    about?: string[];
    address?: string[];
    workingHours?: string[];
    paymentMethods?: string[];
    contact?: string[];
  };
  message?: string;
  /** true = mensagem de sucesso (o form escolhe o tom do banner). */
  ok?: boolean;
};

const GENERIC_SAVE_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';

export async function saveCompanyInfoAction(
  _prevState: CompanyInfoState,
  formData: FormData,
): Promise<CompanyInfoState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar configurações.' };
  }

  const parsed = companyInfoSchema.safeParse({
    about: formData.get('about'),
    address: formData.get('address'),
    workingHours: formData.get('workingHours'),
    paymentMethods: formData.get('paymentMethods'),
    contact: formData.get('contact'),
  });
  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  try {
    await saveCompanyInfo(
      user.tenant.id,
      {
        about: parsed.data.about,
        address: parsed.data.address,
        workingHours: parsed.data.workingHours,
        paymentMethods: parsed.data.paymentMethods,
        contact: parsed.data.contact,
      },
      user.id,
    );
    await prisma.auditLog.create({
      data: { action: 'company_info.update', userId: user.id, tenantId: user.tenant.id },
    });
  } catch (error) {
    console.error('[painel] falha ao salvar dados da empresa:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/configuracoes/empresa');
  // Sobre/endereço gravam em CompanyConfig (INCOMPLETE) — o card de status
  // da configuração em /painel/configuracoes também precisa re-renderizar.
  revalidatePath('/painel/configuracoes');
  revalidatePath('/painel/ia');
  return { ok: true, message: 'Dados salvos. A IA já usa essas informações no atendimento.' };
}
