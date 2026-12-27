import { prisma } from '@smartatende/database';

import {
  addDaysToDate,
  getBrazilDateParts,
  minutesToTimeLabel,
  readAgendaSettings,
  weekdayOfDate,
} from '@/lib/agenda/scheduling-core';
import { isWhatsAppOptedOut, normalizePhoneDigits } from '@/lib/whatsapp/marketing-opt-out';
import {
  loadEvolutionReplyChannel,
  loadMetaReplyChannel,
  type ReplyChannel,
} from '@/lib/whatsapp/reply-channel';

/**
 * Lembretes de agendamento (dez/2026) — worker-safe, SEM server-only/next.
 * O worker chama `processDueReminders` a cada 5 min; o job varre os
 * agendamentos CONFIRMED de hoje e amanhã e envia o lembrete pelo canal
 * WhatsApp ativo do tenant (Meta oficial primeiro, Evolution depois).
 *
 * Regras de segurança/honestidade:
 * - Só envia com configuração EXPLÍCITA do dono (reminderBeforeMinutes1/2;
 *   padrão = desligado) — nunca mandamos lembrete sem opt-in.
 * - Marcadores em Appointment.reminderSentMarkers impedem envio duplicado
 *   (updateMany com NOT has = corrida segura entre workers).
 * - Respeita opt-out de marketing e só envia para telefone válido.
 * - Janela de atraso máxima de 4h: worker fora do ar por horas não
 *   dispara uma enxurrada de lembretes velhos ao voltar.
 * - Falha de UM envio nunca derruba a varredura (try/catch por envio).
 */

/** Janela máxima de atraso (min): passou disso, o lembrete não sai mais. */
const MAX_LATE_MINUTES = 4 * 60;

export type ReminderRunResult = {
  checked: number;
  sent: number;
  skipped: number;
  errors: number;
};

const REMINDER_SELECT = {
  id: true,
  tenantId: true,
  date: true,
  startMinutes: true,
  serviceId: true,
  reminderSentMarkers: true,
  clientPhone: true,
  contact: { select: { name: true, phone: true } },
  service: { select: { name: true } },
  tenant: { select: { name: true } },
} as const;

/** Canais ativos do tenant (Meta primeiro, Evolution depois) — usado
 * pelos lembretes e pela lista de espera. */
export async function loadTenantChannels(tenantId: string): Promise<ReplyChannel[]> {
  const channels: ReplyChannel[] = [];
  const [connections, instances] = await Promise.all([
    prisma.whatsAppConnection.findMany({
      where: {
        tenantId,
        status: 'ACTIVE',
        OR: [{ tokenExpiresAt: null }, { tokenExpiresAt: { gt: new Date() } }],
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    }),
    prisma.evolutionInstance.findMany({
      where: { tenantId, state: 'CONNECTED' },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    }),
  ]);
  for (const connection of connections) {
    const result = await loadMetaReplyChannel(connection.id);
    if (!('channel' in result)) continue;
    channels.push(result.channel);
    break; // primeiro canal ativo basta para lembrete
  }
  if (channels.length === 0) {
    for (const instance of instances) {
      const result = await loadEvolutionReplyChannel(instance.id);
      if (!('channel' in result)) continue;
      channels.push(result.channel);
      break;
    }
  }
  return channels;
}

/** 'YYYY-MM-DD' + minutos → epoch ms (Brasília, sem DST — correto p/ BRT). */
function appointmentEpochMs(date: string, startMinutes: number): number {
  return new Date(`${date}T00:00:00-03:00`).getTime() + startMinutes * 60_000;
}

/** Texto do lembrete em pt-BR, com nome/serviço quando existem. */
function buildReminderText(
  clientName: string | null | undefined,
  serviceName: string | null | undefined,
  companyName: string,
  date: string,
  startMinutes: number,
  today: string,
): string {
  const greeting = clientName?.trim() ? `Olá, ${clientName.trim()}!` : 'Olá!';
  const what = serviceName?.trim() ? serviceName.trim() : 'seu horário';
  const when = date === today ? 'hoje' : 'amanhã';
  const labels = [
    'domingo',
    'segunda-feira',
    'terça-feira',
    'quarta-feira',
    'quinta-feira',
    'sexta-feira',
    'sábado',
  ] as const;
  const [year, month, day] = date.split('-');
  const weekday = labels[weekdayOfDate(date)] ?? '';
  return `${greeting} Lembrete: ${what} com ${companyName} ${when} (${weekday}, ${day}/${month}/${year}) às ${minutesToTimeLabel(startMinutes)}. Se precisar remarcar ou cancelar, responda por aqui.`;
}

/**
 * Envia os lembretes devidos de todos os tenants. Idempotente pelos
 * marcadores — pode rodar em qualquer frequência sem duplicar.
 */
export async function processDueReminders(now: Date = new Date()): Promise<ReminderRunResult> {
  const result: ReminderRunResult = { checked: 0, sent: 0, skipped: 0, errors: 0 };
  const brazil = getBrazilDateParts(now);
  const today = brazil.date;
  const tomorrow = addDaysToDate(today, 1);
  const nowEpoch = now.getTime();

  const appointments = await prisma.appointment.findMany({
    where: { date: { in: [today, tomorrow] }, status: 'CONFIRMED' },
    select: REMINDER_SELECT,
  });
  result.checked = appointments.length;

  // Configurações por tenant (uma leitura por tenant, não por agendamento).
  const settingsByTenant = new Map<
    string,
    { offsets: number[]; companyName: string; channels: ReplyChannel[] }
  >();

  for (const appointment of appointments) {
    try {
      const phone = appointment.contact?.phone ?? appointment.clientPhone;
      const digits = phone ? normalizePhoneDigits(phone) : '';
      if (!/^55\d{10,11}$/.test(digits)) {
        result.skipped += 1;
        continue;
      }
      if (await isWhatsAppOptedOut(appointment.tenantId, digits)) {
        result.skipped += 1;
        continue;
      }

      let tenantEntry = settingsByTenant.get(appointment.tenantId);
      if (!tenantEntry) {
        const settings = await readAgendaSettings(appointment.tenantId);
        const offsets = [settings.reminderBeforeMinutes1, settings.reminderBeforeMinutes2]
          .filter((value): value is number => typeof value === 'number' && value > 0)
          .filter((value, index, list) => list.indexOf(value) === index);
        const channels = await loadTenantChannels(appointment.tenantId);
        tenantEntry = {
          offsets,
          companyName: appointment.tenant.name,
          channels,
        };
        settingsByTenant.set(appointment.tenantId, tenantEntry);
      }

      const apptEpoch = appointmentEpochMs(appointment.date, appointment.startMinutes);
      for (const offset of tenantEntry.offsets) {
        if (appointment.reminderSentMarkers.includes(offset)) continue;
        if (tenantEntry.channels.length === 0) {
          result.skipped += 1;
          break;
        }
        const reminderEpoch = apptEpoch - offset * 60_000;
        const lateBy = nowEpoch - reminderEpoch;
        // Ainda não chegou a hora OU já passou demais OU atendimento começou.
        if (lateBy < 0 || lateBy > MAX_LATE_MINUTES * 60_000 || nowEpoch >= apptEpoch) continue;

        const channel = tenantEntry.channels[0];
        if (!channel) {
          result.skipped += 1;
          continue;
        }
        const text = buildReminderText(
          appointment.contact?.name ?? null,
          appointment.service?.name ?? null,
          tenantEntry.companyName,
          appointment.date,
          appointment.startMinutes,
          today,
        );
        try {
          await channel.send(digits, text);
          // Marca ANTES de seguir (corrida entre 2 workers não duplica:
          // o NOT has torna o update condicional).
          await prisma.appointment.updateMany({
            where: { id: appointment.id, NOT: { reminderSentMarkers: { has: offset } } },
            data: { reminderSentMarkers: { push: offset } },
          });
          result.sent += 1;
        } catch (error) {
          console.error(
            `[reminders] falha ao enviar lembrete (agendamento ${appointment.id}):`,
            error instanceof Error ? error.message : error,
          );
          result.errors += 1;
        }
      }
    } catch (error) {
      console.error(
        `[reminders] falha ao processar agendamento ${appointment.id}:`,
        error instanceof Error ? error.message : error,
      );
      result.errors += 1;
    }
  }

  return result;
}
