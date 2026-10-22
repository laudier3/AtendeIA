/**
 * Labels/variants do sistema de feedback — fonte ÚNICA para o diálogo de
 * envio (painel) e as páginas de triagem (/admin/feedback). Sem imports
 * pesados: client e server importam daqui.
 */

export type FeedbackCategory = 'SUGGESTION' | 'BUG' | 'COMPLAINT' | 'PRAISE' | 'RATING';
export type FeedbackPriority = 'LOW' | 'MEDIUM' | 'HIGH';
export type FeedbackStatus = 'RECEIVED' | 'IN_ANALYSIS' | 'COMPLETED' | 'REJECTED';

export const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  SUGGESTION: 'Sugestão',
  BUG: 'Bug',
  COMPLAINT: 'Reclamação',
  PRAISE: 'Elogio',
  RATING: 'Avaliação',
};

export const FEEDBACK_CATEGORY_ORDER: FeedbackCategory[] = [
  'SUGGESTION',
  'BUG',
  'COMPLAINT',
  'PRAISE',
  'RATING',
];

export const FEEDBACK_PRIORITY_LABELS: Record<FeedbackPriority, string> = {
  LOW: 'Baixa',
  MEDIUM: 'Média',
  HIGH: 'Alta',
};

export const FEEDBACK_PRIORITY_ORDER: FeedbackPriority[] = ['LOW', 'MEDIUM', 'HIGH'];

export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  RECEIVED: 'Recebido',
  IN_ANALYSIS: 'Em análise',
  COMPLETED: 'Concluído',
  REJECTED: 'Recusado',
};

export const FEEDBACK_STATUS_ORDER: FeedbackStatus[] = [
  'RECEIVED',
  'IN_ANALYSIS',
  'COMPLETED',
  'REJECTED',
];

/** Variants dos AdminBadge (mesma linguagem do resto do /admin). */
export const FEEDBACK_STATUS_VARIANTS: Record<
  FeedbackStatus,
  'default' | 'outline' | 'secondary' | 'destructive'
> = {
  RECEIVED: 'default',
  IN_ANALYSIS: 'secondary',
  COMPLETED: 'outline',
  REJECTED: 'destructive',
};

export const FEEDBACK_PRIORITY_VARIANTS: Record<
  FeedbackPriority,
  'default' | 'outline' | 'secondary' | 'destructive'
> = {
  LOW: 'outline',
  MEDIUM: 'secondary',
  HIGH: 'destructive',
};

export const FEEDBACK_CATEGORY_VARIANTS: Record<
  FeedbackCategory,
  'default' | 'outline' | 'secondary' | 'destructive'
> = {
  SUGGESTION: 'default',
  BUG: 'destructive',
  COMPLAINT: 'secondary',
  PRAISE: 'outline',
  RATING: 'secondary',
};
