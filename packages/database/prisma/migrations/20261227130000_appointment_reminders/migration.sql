-- AlterTable: lembres configuráveis por tenant
ALTER TABLE "AgendaSettings" ADD COLUMN     "reminderBeforeMinutes1" INTEGER,
ADD COLUMN     "reminderBeforeMinutes2" INTEGER;

-- AlterTable: marcadores de lembrete enviado por agendamento
ALTER TABLE "Appointment" ADD COLUMN     "reminderSentMarkers" INTEGER[] DEFAULT '{}';
