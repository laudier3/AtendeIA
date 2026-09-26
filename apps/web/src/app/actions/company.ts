'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { prisma } from '@smartatende/database';
import { companyInfoSchema, companyServiceSchema } from '@smartatende/validation';

import { saveCompanyInfo } from '@/lib/ai/company-info-core';
import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';

/**
 * Server Action do formulário "dados da empresa" (IA). A permissão é
 * revalidada no SERVIDOR e o tenant vem da sessão — o client nunca
 * informa escopo (spec: nunca confiar no frontend para autorização).
 */

export type CompanyInfoState = {
  errors?: { servicesJson?: string[] };
  message?: string;
  /** true = mensagem de sucesso (o form escolhe o tom do banner). */
  ok?: boolean;
};

const GENERIC_SAVE_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';
const MAX_SERVICES = 100;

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
    servicesJson: formData.get('servicesJson'),
  });
  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  // Lista serializada pelo client — valida cada item com o schema de
  // serviço (erro vira mensagem única; o client já valida por campo).
  let services: z.infer<typeof companyServiceSchema>[];
  try {
    const raw: unknown = JSON.parse(parsed.data.servicesJson);
    const list = z
      .array(companyServiceSchema)
      .max(MAX_SERVICES, `Muitos serviços (máx. ${MAX_SERVICES})`)
      .safeParse(raw);
    if (!list.success) {
      return {
        errors: {
          servicesJson: [
            'Revise a lista de serviços: nome obrigatório (2–120 caracteres), preço e duração válidos.',
          ],
        },
      };
    }
    services = list.data;
  } catch {
    return { errors: { servicesJson: ['Lista de serviços inválida. Recarregue a página.'] } };
  }

  try {
    await saveCompanyInfo(user.tenant.id, {
      about: parsed.data.about,
      address: parsed.data.address,
      workingHours: parsed.data.workingHours,
      paymentMethods: parsed.data.paymentMethods,
      contact: parsed.data.contact,
      // Normaliza undefined → null (exactOptionalPropertyTypes).
      services: services.map((service) => ({
        name: service.name,
        description: service.description ?? null,
        priceCents: service.priceCents ?? null,
        durationMinutes: service.durationMinutes ?? null,
      })),
    });
    await prisma.auditLog.create({
      data: { action: 'company_info.update', userId: user.id, tenantId: user.tenant.id },
    });
  } catch (error) {
    console.error('[painel] falha ao salvar dados da empresa:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/configuracoes/empresa');
  revalidatePath('/painel/ia');
  return { ok: true, message: 'Dados salvos. A IA já usa essas informações no atendimento.' };
}
