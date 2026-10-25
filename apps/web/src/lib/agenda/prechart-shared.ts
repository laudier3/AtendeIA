// ─── Tipos e rótulos do pré-prontuário ─────────────────────────────
// Módulo SEM importações (browser-safe E worker-safe): os client
// components importam daqui — nunca do core, que puxa o Prisma para o
// bundle. O core re-exporta estes mesmos símbolos para quem vive no
// servidor.

export type PreChartStatusKey = 'DRAFT' | 'PENDING_REVIEW' | 'REVIEWED';

/** O que falta para o pré-prontuário sair de DRAFT. */
export type PreChartMissingKey = 'contato' | 'nome' | 'cpf';

export const PRECHART_MISSING_LABELS: Record<PreChartMissingKey, string> = {
  contato: 'Vincular um contato ao agendamento',
  nome: 'Nome completo do cliente',
  cpf: 'CPF do cliente (o serviço exige documento)',
};
