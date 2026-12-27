'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';
import { serviceCatalogSchema, uuidSchema } from '@smartatende/validation';

import {
  createService,
  duplicateService,
  ServiceValidationError,
  setServiceActive,
  updateService,
} from '@/lib/agenda/services';
import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';
import { validatePhotoUrl } from '@/lib/agenda/photo-url';

/**
 * Server Actions do catálogo central de serviços (Fase 12). Permissão
 * revalidada no SERVIDOR e tenant da sessão — o client nunca informa
 * escopo. O catálogo é a fonte única para agenda, profissionais e IA.
 */

export type ServiceActionState = {
  errors?: { name?: string[] };
  message?: string;
  /** true = mensagem de sucesso (o form escolhe o tom do banner). */
  ok?: boolean;
  /** Item recém-criado — o form de profissional usa para vincular na
   * hora, sem perder o que já foi preenchido. */
  service?: { id: string; name: string };
};

/** Extrai os campos de produto que NÃO passam pelo zod: variações
 * (JSON string do client) e validação de URL da foto. O resto
 * (sku/estoque/promo) já vem validado em parsed.data. */
function productFields(
  formData: FormData,
): { ok: false; message: string } | { ok: true; variations?: unknown } {
  let variationsRaw: unknown;
  const variationsText = String(formData.get('variations') ?? '');
  if (variationsText.trim() !== '') {
    try {
      variationsRaw = JSON.parse(variationsText);
    } catch {
      return { ok: false, message: 'Variações inválidas. Recarregue e tente de novo.' };
    }
  }
  return {
    ok: true,
    ...(variationsRaw !== undefined ? { variations: variationsRaw } : {}),
  };
}

const GENERIC_SAVE_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';
const PERMISSION_MESSAGE = 'Seu perfil não tem permissão para alterar o catálogo.';

/** ''/null → null (sob consulta/não informado); número inteiro → número;
 * resto → 'invalid'. */
function numberOrNull(raw: FormDataEntryValue | null): number | null | 'invalid' {
  if (raw === null || String(raw).trim() === '') return null;
  const value = Number(String(raw));
  return Number.isInteger(value) ? value : 'invalid';
}

function numberFields(formData: FormData): {
  priceCents: number | null | 'invalid';
  durationMinutes: number | null | 'invalid';
  gapMinutes: number | null | 'invalid';
} {
  return {
    priceCents: numberOrNull(formData.get('priceCents')),
    durationMinutes: numberOrNull(formData.get('durationMinutes')),
    gapMinutes: numberOrNull(formData.get('gapMinutes')),
  };
}

function numericError(fields: {
  priceCents: number | null | 'invalid';
  durationMinutes: number | null | 'invalid';
  gapMinutes: number | null | 'invalid';
}): string | null {
  if (fields.priceCents === 'invalid') return 'Preço inválido (use centavos inteiros).';
  if (fields.durationMinutes === 'invalid') return 'Duração inválida (minutos inteiros).';
  if (fields.gapMinutes === 'invalid') return 'Intervalo inválido (minutos inteiros).';
  return null;
}

/** Cria ou edita (hidden serviceId) um item do catálogo. */
export async function saveServiceAction(
  _prevState: ServiceActionState,
  formData: FormData,
): Promise<ServiceActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PERMISSION_MESSAGE };

  const serviceId = formData.get('serviceId');
  const fields = numberFields(formData);
  const numeric = numericError(fields);
  if (numeric) return { message: numeric };

  const parsed = serviceCatalogSchema.safeParse({
    name: formData.get('name'),
    description: formData.get('description') ?? '',
    category: formData.get('category') ?? '',
    segment: formData.get('segment') ?? '',
    kind: formData.get('kind') ?? '',
    modality: formData.get('modality') ?? '',
    priceCents: fields.priceCents,
    durationMinutes: fields.durationMinutes,
    gapMinutes: fields.gapMinutes,
    requirements: formData.get('requirements') ?? '',
    internalNotes: formData.get('internalNotes') ?? '',
    sku: String(formData.get('sku') ?? ''),
    stockQuantity: String(formData.get('stockQuantity') ?? ''),
    ...(formData.get('promoPriceCents') !== null
      ? { promoPriceCents: numberOrNull(formData.get('promoPriceCents')) }
      : {}),
    imageUrl: String(formData.get('imageUrl') ?? ''),
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  const product = productFields(formData);
  if (!product.ok) return { message: product.message };

  // URL da foto: política de foto (só https, sem credenciais embutidas).
  const imageText = String(formData.get('imageUrl') ?? '').trim();
  if (imageText !== '') {
    const photo = validatePhotoUrl(imageText);
    if (!photo.ok) return { message: `Foto: ${photo.error}` };
  }

  const input = {
    name: parsed.data.name,
    ...(parsed.data.description ? { description: parsed.data.description } : {}),
    ...(parsed.data.category ? { category: parsed.data.category } : {}),
    ...(parsed.data.segment ? { segment: parsed.data.segment } : {}),
    ...(parsed.data.kind ? { kind: parsed.data.kind } : {}),
    ...(parsed.data.modality ? { modality: parsed.data.modality } : {}),
    priceCents: parsed.data.priceCents ?? null,
    durationMinutes: parsed.data.durationMinutes ?? null,
    gapMinutes: parsed.data.gapMinutes ?? null,
    ...(parsed.data.requirements ? { requirements: parsed.data.requirements } : {}),
    ...(parsed.data.internalNotes ? { internalNotes: parsed.data.internalNotes } : {}),
    ...(parsed.data.sku ? { sku: parsed.data.sku } : {}),
    stockQuantity: parsed.data.stockQuantity ?? null,
    promoPriceCents: parsed.data.promoPriceCents ?? null,
    ...(parsed.data.imageUrl ? { imageUrl: parsed.data.imageUrl } : {}),
    ...(product.variations !== undefined ? { variations: product.variations } : {}),
  };

  try {
    if (serviceId && String(serviceId).trim()) {
      if (!uuidSchema.safeParse(String(serviceId)).success) {
        return { message: 'Item inválido. Recarregue a página.' };
      }
      const updated = await updateService(user.tenant.id, String(serviceId), input);
      if (updated === null) return { message: 'Item não encontrado.' };
      await prisma.auditLog.create({
        data: { action: 'catalog.service.update', userId: user.id, tenantId: user.tenant.id },
      });
    } else {
      const created = await createService(user.tenant.id, input);
      await prisma.auditLog.create({
        data: { action: 'catalog.service.create', userId: user.id, tenantId: user.tenant.id },
      });
      // O return do branch de criação passava por cima do revalidatePath
      // do final: a action respondia só com o state (banner) e a lista
      // NÃO era re-renderizada no mesmo roundtrip (Next 16 só re-renderiza
      // a rota atual quando a action revalida/atualiza o cache).
      revalidatePath('/painel/agenda/servicos', 'layout');
      return {
        ok: true,
        message: 'Item adicionado ao catálogo.',
        service: { id: created.id, name: created.name },
      };
    }
  } catch (error) {
    if (error instanceof ServiceValidationError) return { message: error.message };
    console.error('[painel] falha ao salvar item do catálogo:', error);
    return { message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/agenda/servicos', 'layout');
  return { ok: true, message: 'Item atualizado.' };
}

/** Duplica um item do catálogo (sem vínculos de profissional). */
export async function duplicateServiceAction(
  _prevState: ServiceActionState,
  formData: FormData,
): Promise<ServiceActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PERMISSION_MESSAGE };

  const serviceId = String(formData.get('serviceId') ?? '');
  if (!uuidSchema.safeParse(serviceId).success) return { message: 'Item inválido.' };
  try {
    const duplicated = await duplicateService(user.tenant.id, serviceId);
    if (duplicated === null) return { message: 'Item não encontrado.' };
    await prisma.auditLog.create({
      data: { action: 'catalog.service.duplicate', userId: user.id, tenantId: user.tenant.id },
    });
  } catch (error) {
    console.error('[painel] falha ao duplicar item do catálogo:', error);
    return { message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/agenda/servicos', 'layout');
  return { ok: true, message: 'Item duplicado.' };
}

/** Ativa/desativa um item (histórico e vínculos preservados). */
export async function toggleServiceAction(
  _prevState: ServiceActionState,
  formData: FormData,
): Promise<ServiceActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PERMISSION_MESSAGE };

  const serviceId = String(formData.get('serviceId') ?? '');
  const active = String(formData.get('active') ?? '') === 'true';
  if (!uuidSchema.safeParse(serviceId).success) return { message: 'Item inválido.' };
  try {
    const changed = await setServiceActive(user.tenant.id, serviceId, active);
    if (!changed) return { message: 'Item não encontrado.' };
    await prisma.auditLog.create({
      data: {
        action: active ? 'catalog.service.activate' : 'catalog.service.deactivate',
        userId: user.id,
        tenantId: user.tenant.id,
      },
    });
  } catch (error) {
    console.error('[painel] falha ao alternar item do catálogo:', error);
    return { message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/agenda/servicos', 'layout');
  return { ok: true, message: active ? 'Item ativado.' : 'Item desativado.' };
}

/** Criação rápida de serviço DENTRO do formulário de profissional (o form
 * recebe o item criado em state.service e vincula na hora — nada do que já
 * foi preenchido se perde). */
export async function quickCreateServiceAction(
  _prevState: ServiceActionState,
  formData: FormData,
): Promise<ServiceActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PERMISSION_MESSAGE };

  const fields = numberFields(formData);
  const numeric = numericError(fields);
  if (numeric) return { message: numeric };

  const parsed = serviceCatalogSchema.safeParse({
    name: formData.get('name'),
    description: formData.get('description') ?? '',
    category: formData.get('category') ?? '',
    kind: formData.get('kind') ?? '',
    modality: formData.get('modality') ?? '',
    priceCents: fields.priceCents,
    durationMinutes: fields.durationMinutes,
    gapMinutes: fields.gapMinutes,
  });
  if (!parsed.success) {
    return {
      errors: parsed.error.flatten().fieldErrors as { name?: string[] },
      message: 'Revise os campos do novo procedimento.',
    };
  }

  try {
    const created = await createService(user.tenant.id, {
      name: parsed.data.name,
      ...(parsed.data.description ? { description: parsed.data.description } : {}),
      ...(parsed.data.category ? { category: parsed.data.category } : {}),
      ...(parsed.data.kind ? { kind: parsed.data.kind } : {}),
      ...(parsed.data.modality ? { modality: parsed.data.modality } : {}),
      priceCents: parsed.data.priceCents ?? null,
      durationMinutes: parsed.data.durationMinutes ?? null,
      gapMinutes: parsed.data.gapMinutes ?? null,
    });
    await prisma.auditLog.create({
      data: { action: 'catalog.service.create', userId: user.id, tenantId: user.tenant.id },
    });
    return {
      ok: true,
      message: `"${created.name}" criado e vinculado.`,
      service: { id: created.id, name: created.name },
    };
  } catch (error) {
    if (error instanceof ServiceValidationError) return { message: error.message };
    console.error('[painel] falha ao criar procedimento no formulário:', error);
    return { message: GENERIC_SAVE_ERROR };
  }
}
