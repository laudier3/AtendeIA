'use server';

// ─── Server Actions da Autonomia da IA (Fase 5) ───────────────────
// Níveis ASSISTED/SEMI/AUTONOMOUS + limites + kill switch. Só o dono
// (canManageTenant) mexe — auditado. O motor de execução lê o MESMO
// estado (getEffectiveAutonomy) — nunca duas fontes de verdade.

import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';

import { getCurrentUser } from '@/lib/auth';
import { canManageTenant } from '@/lib/analytics';
import { AUTONOMY_LIMITS, parseAllowedHours } from '@/lib/autonomy/autonomy';

export type AutonomyFormState = {
  errors?: Record<string, string[]>;
  message?: string;
  ok?: boolean;
};

const SESSION_EXPIRED = 'Sessão expirada. Entre novamente.';
const LEVELS = ['ASSISTED', 'SEMI', 'AUTONOMOUS'] as const;

/** Salva nível, habilitação, teto diário e janela de horário permitida. */
export async function saveAutonomyAction(
  _prevState: AutonomyFormState,
  formData: FormData,
): Promise<AutonomyFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };
  if (!canManageTenant(user.tenant.role))
    return { message: 'Sem permissão para configurar a autonomia.' };

  const levelRaw = formData.get('level');
  const level =
    typeof levelRaw === 'string' && (LEVELS as readonly string[]).includes(levelRaw)
      ? (levelRaw as (typeof LEVELS)[number])
      : null;
  if (!level) return { errors: { level: ['Nível inválido.'] } };

  const enabled = formData.get('enabled') === 'on';
  const maxMessagesRaw = formData.get('maxMessagesPerDay');
  const maxMessagesPerDay = Number.parseInt(
    typeof maxMessagesRaw === 'string' ? maxMessagesRaw : '',
    10,
  );
  if (
    !Number.isInteger(maxMessagesPerDay) ||
    maxMessagesPerDay < AUTONOMY_LIMITS.minMaxMessagesPerDay ||
    maxMessagesPerDay > AUTONOMY_LIMITS.maxMessagesPerDayCap
  ) {
    return {
      errors: {
        maxMessagesPerDay: [
          `Teto diário precisa ser um número entre ${AUTONOMY_LIMITS.minMaxMessagesPerDay} e ${AUTONOMY_LIMITS.maxMessagesPerDayCap}.`,
        ],
      },
    };
  }

  const allowedHours = parseAllowedHours({
    start: Number(formData.get('allowedStart')),
    end: Number(formData.get('allowedEnd')),
    weekdays: formData.getAll('allowedWeekdays').map((value) => Number(value)),
  });
  if (!allowedHours) {
    return {
      errors: {
        allowedStart: ['Janela de horário inválida — escolha hora inicial, final e dias.'],
      },
    };
  }

  await prisma.autonomySettings.upsert({
    where: { tenantId: user.tenant.id },
    create: {
      tenantId: user.tenant.id,
      level,
      enabled,
      maxMessagesPerDay,
      allowedHours: allowedHours as unknown as object,
      updatedById: user.id,
    },
    update: {
      level,
      enabled,
      maxMessagesPerDay,
      allowedHours: allowedHours as unknown as object,
      updatedById: user.id,
      // Religar a autonomia limpa o kill switch (escolha explícita).
      ...(enabled ? { killSwitchAt: null, killSwitchReason: null } : {}),
    },
  });
  await prisma.auditLog.create({
    data: {
      action: 'autonomy.settings_updated',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { level, enabled, maxMessagesPerDay },
    },
  });
  revalidatePath('/painel/autonomia');
  return { ok: true, message: 'Configuração de autonomia salva.' };
}

/** Interrompe TODAS as automações na hora (kill switch global). */
export async function killSwitchAction(
  _prevState: AutonomyFormState,
  formData: FormData,
): Promise<AutonomyFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };
  if (!canManageTenant(user.tenant.role)) return { message: 'Sem permissão.' };

  const reasonRaw = formData.get('reason');
  const reason =
    typeof reasonRaw === 'string' && reasonRaw.trim().length > 0
      ? reasonRaw.trim().slice(0, 200)
      : null;

  await prisma.autonomySettings.upsert({
    where: { tenantId: user.tenant.id },
    create: {
      tenantId: user.tenant.id,
      enabled: false,
      killSwitchAt: new Date(),
      killSwitchReason: reason,
      updatedById: user.id,
    },
    update: {
      enabled: false,
      killSwitchAt: new Date(),
      killSwitchReason: reason,
      updatedById: user.id,
    },
  });
  await prisma.auditLog.create({
    data: {
      action: 'autonomy.kill_switch',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { reason: reason ?? null },
    },
  });
  revalidatePath('/painel/autonomia');
  return { ok: true, message: 'Todas as automações foram interrompidas.' };
}
